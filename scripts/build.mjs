import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { watch as watchFiles } from "node:fs";
import { copyFile, cp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build, context } from "esbuild";
import { loadDevExtensionKey, extensionIdFromKey } from "./dev-extension-key.mjs";
import { validateSpotifyClientId } from "./spotify-client-id.mjs";
import { parseSpotifyFlag, stripSpotifyFromManifest } from "./spotify-flag.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const dev = process.argv.includes("--dev");
const dist = resolve(root, dev ? "dist-dev" : "dist");
const publicDirectory = resolve(root, "public");
const publicManifest = resolve(publicDirectory, "manifest.json");
const mistlib = resolve(root, "node_modules/@tik-choco/mistlib");
const mistai = resolve(root, "node_modules/@tik-choco/mistai");
const mistseed = resolve(root, "node_modules/@tik-choco/mistseed");
const mistvault = resolve(root, "node_modules/@tik-choco/mistvault");
const watch = process.argv.includes("--watch");
const spotifyEnabled = parseSpotifyFlag(process.env.TCJB_SPOTIFY);
const requestedClientId = validateSpotifyClientId(process.env.TCJB_SPOTIFY_CLIENT_ID);
// A build without Spotify embeds no Client ID, even when one is provided.
const spotifyClientId = spotifyEnabled ? requestedClientId : "";
console.log(`Spotify 連携: ${spotifyEnabled ? "有効" : "無効"}`);
console.log(`Spotify Client ID: 組み込み${spotifyClientId ? "あり" : "なし"}`);
if (!spotifyEnabled && requestedClientId) console.log("TCJB_SPOTIFY_CLIENT_ID は Spotify 連携が無効のため無視します。");
/** Commit-derived and therefore reproducible: short hash, "+" when the tree has uncommitted changes, and the commit date. */
function buildId() {
  try {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    // Untracked (non-ignored) files count as changes too; a watch build is marked because edits after startup do not refresh the id.
    const dirty = watch || git("status", "--porcelain", "--untracked-files=normal") ? "+" : "";
    return `${git("rev-parse", "--short=7", "HEAD")}${dirty} (${watch ? "watch" : git("log", "-1", "--format=%cs")})`;
  } catch {
    return "unknown";
  }
}
const base = {
  absWorkingDir: root, outdir: dist, bundle: true, target: "chrome120", logLevel: "info",
  define: { __DEV__: String(dev), __SPOTIFY_ENABLED__: String(spotifyEnabled), __SPOTIFY_CLIENT_ID__: JSON.stringify(spotifyClientId), __BUILD_ID__: JSON.stringify(buildId()) },
};
const rawCss = {
  name: "raw-css",
  setup(plugin) {
    plugin.onResolve({ filter: /\.css\?raw$/ }, args => ({
      path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: "raw-css",
    }));
    plugin.onLoad({ filter: /\.css$/, namespace: "raw-css" }, async args => ({
      contents: await readFile(args.path, "utf8"), loader: "text", watchFiles: [args.path],
    }));
  },
};
const bundles = [
  { ...base, format: "esm", entryPoints: {
    background: "src/background/index.ts",
    offscreen: "src/offscreen/offscreen.ts",
    dashboard: "src/dashboard/main.tsx",
    popup: "src/popup/main.tsx",
    player: "src/panel/main.ts",
  } },
  { ...base, plugins: [rawCss], format: "iife", entryPoints: {
    overlay: "src/content/overlay.ts",
    youtube: "src/content/youtube.ts",
    nowplaying: "src/content/nowplaying.ts",
  } },
];

async function copyAssets() {
  await Promise.all(["embed-frame.html", "embed-frame.js", "embed-frame.css"].map(file =>
    rm(resolve(dist, file), { force: true })));
  await cp(publicDirectory, dist, { recursive: true, filter: (source) => !dev || source !== publicManifest });
  await Promise.all([
    cp(resolve(root, "docs/licenses"), resolve(dist, "licenses"), { recursive: true }),
    copyFile(resolve(root, "docs/THIRD_PARTY_NOTICES.md"), resolve(dist, "THIRD_PARTY_NOTICES.md")),
    copyFile(resolve(mistlib, "mistlib_wasm_bg.wasm"), resolve(dist, "mistlib_wasm_bg.wasm")),
    copyFile(resolve(mistlib, "LICENSE"), resolve(dist, "mistlib-LICENSE")),
    copyFile(resolve(mistai, "LICENSE"), resolve(dist, "mistai-LICENSE")),
    copyFile(resolve(mistseed, "LICENSE"), resolve(dist, "mistseed-LICENSE")),
    copyFile(resolve(mistvault, "LICENSE"), resolve(dist, "mistvault-LICENSE")),
  ]);
  if (!dev && !spotifyEnabled) {
    const manifest = stripSpotifyFromManifest(JSON.parse(await readFile(publicManifest, "utf8")));
    await writeFile(resolve(dist, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  }
}

async function finishBuild() {
  await copyAssets();
  if (dev) {
    const key = await loadDevExtensionKey();
    const extensionId = extensionIdFromKey(key);
    const source = JSON.parse(await readFile(publicManifest, "utf8"));
    const manifest = spotifyEnabled ? source : stripSpotifyFromManifest(source);
    manifest.name = "TC Jukebox (Dev)";
    manifest.version_name = `${manifest.version}-dev`;
    manifest.key = key;
    await writeFile(resolve(dist, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    await writeFile(resolve(dist, "dev-extension-id.txt"), extensionId + "\n");
    console.log(`開発版の拡張機能 ID: ${extensionId}`);
  }
  await validateDist();
  if (dev) {
    const buildId = randomUUID();
    const temporary = resolve(dist, `dev-build.${buildId}.tmp`);
    await writeFile(temporary, JSON.stringify({ buildId }) + "\n");
    await rename(temporary, resolve(dist, "dev-build.json"));
  }
}

async function validateDist() {
  const manifest = JSON.parse(await readFile(resolve(dist, "manifest.json"), "utf8"));
  const expectedCsp = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; base-uri 'none'; connect-src 'self' https: wss: ws://localhost:* ws://127.0.0.1:* http://localhost:* http://127.0.0.1:*";
  if (manifest.manifest_version !== 3 || manifest.background?.type !== "module" ||
      manifest.options_page !== "dashboard.html" || manifest.side_panel?.default_path !== "player.html" ||
      !manifest.permissions?.includes("sidePanel") || !manifest.permissions?.includes("activeTab") || manifest.action?.default_popup !== "popup.html" ||
      manifest.content_security_policy?.extension_pages !== expectedCsp) {
    throw new Error("Manifest V3 の設定を確認してください。");
  }
  if (manifest.web_accessible_resources !== undefined || manifest.permissions.includes("tabs")) {
    throw new Error("再生方法と権限の設定を確認してください。");
  }
  const pages = [manifest.options_page, manifest.side_panel.default_path, manifest.action.default_popup, "offscreen.html"];
  const references = new Set([
    ...pages,
    manifest.background.service_worker,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...manifest.content_scripts.flatMap((script) => [...script.js, ...(script.css ?? [])]),
    "mistlib_wasm_bg.wasm",
    "mistlib-LICENSE",
    "mistai-LICENSE",
    "mistseed-LICENSE",
    "mistvault-LICENSE",
  ]);
  for (const page of pages) {
    const html = await readFile(resolve(dist, page), "utf8");
    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) references.add(match[1]);
  }
  for (const file of references) {
    if (typeof file !== "string" || !file || !resolve(dist, file).startsWith(dist + sep)) {
      throw new Error(`パッケージの参照先が不正です: ${file}`);
    }
    const info = await stat(resolve(dist, file)).catch(() => undefined);
    if (!info?.isFile() || !info.size) throw new Error(`dist に必要なファイルがありません: ${file}`);
  }
  console.log(`Manifest V3 と参照ファイル ${references.size} 件を検証しました。`);
}

execFileSync(process.execPath, [resolve(root, "node_modules/typescript/bin/tsc"), "--noEmit"], {
  cwd: root, stdio: "inherit",
});
// A production archive must contain only files generated by the current build.
if (!dev && !watch) await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

if (watch && dev) {
  const contexts = await Promise.all(bundles.map((options) => context(options)));
  const watchers = [];
  let refresh = Promise.resolve();
  let debounce;
  const rebuild = async () => {
    await Promise.all(contexts.map((bundle) => bundle.rebuild()));
    await finishBuild();
  };
  const scheduleRebuild = () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      refresh = refresh.then(rebuild).catch((error) => console.error(error.message));
    }, 100);
  };
  const stop = async () => {
    for (const watcher of watchers) watcher.close();
    clearTimeout(debounce);
    await refresh;
    await Promise.all(contexts.map((bundle) => bundle.dispose()));
  };
  try {
    for (const directory of [resolve(root, "src"), publicDirectory]) {
      watchers.push(watchFiles(directory, { recursive: true }, scheduleRebuild));
    }
    refresh = rebuild();
    await refresh;
    console.log("開発版のファイル変更を監視しています。");
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, stop);
  } catch (error) {
    refresh = refresh.catch(() => {});
    await stop();
    throw error;
  }
} else if (watch) {
  const contexts = await Promise.all(bundles.map((options) => context(options)));
  try {
    await Promise.all(contexts.map((bundle) => bundle.rebuild()));
    await copyAssets();
    await validateDist();
    await Promise.all(contexts.map((bundle) => bundle.watch()));
    let refreshAssets = Promise.resolve();
    const watcher = watchFiles(publicDirectory, { recursive: true }, () => {
      refreshAssets = refreshAssets.then(async () => {
        await copyAssets();
        await validateDist();
      }).catch((error) => console.error(error.message));
    });
    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.once(signal, async () => {
        watcher.close();
        await Promise.all(contexts.map((bundle) => bundle.dispose()));
      });
    }
  } catch (error) {
    await Promise.all(contexts.map((bundle) => bundle.dispose()));
    throw error;
  }
} else {
  await Promise.all(bundles.map((options) => build(options)));
  await finishBuild();
}
