import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codeProblems, htmlProblems } from "./release-code.mjs";
import { spotifyManifestProblems } from "./spotify-flag.mjs";
import { listFiles, readReleaseVersion, zipPath } from "./release-config.mjs";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const maxZipBytes = 2 * 1024 ** 3;

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

function scriptPolicy(manifest) {
  const csp = manifest?.content_security_policy?.extension_pages;
  if (typeof csp !== "string") return false;
  const directives = csp.split(";").map((directive) => directive.trim().split(/\s+/));
  const scripts = directives.filter(([name]) => name === "script-src");
  return scripts.length === 1 && scripts[0].join(" ") === "script-src 'self' 'wasm-unsafe-eval'";
}

const mediaCaptureApis = ["captureStream", "createMediaElementSource"];

/** Returns "youtube.com" or "youtube-nocookie.com" when a match pattern can reach YouTube. */
export function youtubeHost(pattern) {
  if (pattern === "<all_urls>") return "youtube.com";
  const host = /^[^:]+:\/\/([^/]*)/.exec(pattern)?.[1]?.toLowerCase();
  if (!host) return undefined;
  if (host === "*") return "youtube.com";
  const name = host.replace(/^\*\./, "");
  for (const domain of ["youtube-nocookie.com", "youtube.com"]) {
    if (name === domain || name.endsWith(`.${domain}`)) return domain;
  }
  return undefined;
}

export async function runReleaseChecks({ root = projectRoot, write = console.log, env = process.env } = {}) {
  const checks = [];
  const warnings = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    write(`[${ok ? "PASS" : "FAIL"}] ${name} — ${detail}`);
  };
  const warn = (message) => {
    warnings.push(message);
    write(`[WARN] ${message}`);
  };

  let version;
  try {
    version = await readReleaseVersion(root);
    check("バージョン一致", true, version);
  } catch (error) {
    check("バージョン一致", false, error.message);
  }
  const sourceManifest = await readJson(resolve(root, "public/manifest.json")).catch(() => undefined);
  const distManifest = await readJson(resolve(root, "dist/manifest.json")).catch(() => undefined);
  check("dist manifest", Boolean(distManifest && version && distManifest.version === version),
    distManifest ? `version ${distManifest.version}` : "未作成または不正です。本番ビルドを実行してください");
  check("manifest key", Boolean(sourceManifest && distManifest && !Object.hasOwn(sourceManifest, "key") && !Object.hasOwn(distManifest, "key")),
    "public と dist の key の有無を確認");
  check("CSP", scriptPolicy(sourceManifest) && scriptPolicy(distManifest), "script-src 'self' 'wasm-unsafe-eval'");

  const files = await listFiles(resolve(root, "dist")).catch(() => []);
  const devFiles = files.filter((file) => /(^|\/)(?:dev-build\.json|dev-extension-id\.txt)$/.test(file));
  check("開発用ファイル", files.length > 0 && devFiles.length === 0,
    devFiles.length ? devFiles.join(", ") : `${files.length} ファイルを確認`);
  const jsFiles = files.filter((file) => /\.(?:m?js|cjs)$/.test(file));
  const htmlFiles = files.filter((file) => /\.html?$/i.test(file));
  const devCode = [];
  const remoteCode = [];
  const youtubeSearch = [];
  for (const file of [...jsFiles, ...htmlFiles]) {
    try {
      const source = await readFile(resolve(root, "dist", file), "utf8");
      if (source.includes("youtube.com/results")) youtubeSearch.push(file);
      const problems = htmlFiles.includes(file) ? htmlProblems(source) : codeProblems(source);
      if (problems.includes("開発用コード")) devCode.push(file);
      for (const problem of problems.filter((item) => item !== "開発用コード")) remoteCode.push(`${file} (${problem})`);
    } catch {
      remoteCode.push(`${file} (読み取り失敗)`);
    }
  }
  check("開発用コード", jsFiles.length > 0 && devCode.length === 0, devCode.join(", ") || `${jsFiles.length} JS ファイルを確認`);
  check("リモートコード・eval", jsFiles.length > 0 && remoteCode.length === 0, remoteCode.join(", ") || `${jsFiles.length} JS と ${htmlFiles.length} HTML ファイルの静的検査に合格`);

  check("YouTube 検索 URL", jsFiles.length > 0 && youtubeSearch.length === 0,
    youtubeSearch.join(", ") || "youtube.com/results の参照なし");

  // A manifest without the identity permission is the Spotify-disabled variant (TCJB_SPOTIFY off).
  const spotifyDisabled = Boolean(distManifest) && !distManifest.permissions?.includes("identity");
  write(`Spotify 連携: ${spotifyDisabled ? "無効ビルド (Spotify なし)" : "有効ビルド"}`);
  if (spotifyDisabled) {
    const leftovers = spotifyManifestProblems(distManifest);
    const embedded = [];
    const configured = env.TCJB_SPOTIFY_CLIENT_ID;
    for (const file of jsFiles) {
      const source = await readFile(resolve(root, "dist", file), "utf8").catch(() => "");
      if (/typeof\s*["'][0-9a-f]{32}["']/i.test(source) || (configured && source.includes(configured))) embedded.push(file);
    }
    check("Spotify 無効ビルド", leftovers.length === 0 && embedded.length === 0,
      [...leftovers, ...embedded.map((file) => `${file} (Client ID 組み込み)`)].join(", ")
      || "manifest に Spotify のホスト・identity 権限・content script がなく、Client ID の組み込みもなし");
  }

  let listing;
  for (const document of ["PRIVACY.md", "docs/store/LISTING.md"]) {
    try {
      const content = await readFile(resolve(root, document), "utf8");
      if (document === "docs/store/LISTING.md") listing = content;
      check(document, true, "作成済み");
    } catch {
      check(document, false, "未作成または読み取り不可");
    }
  }
  const manifest = distManifest ?? sourceManifest;
  const youtubeProblems = [];
  for (const [label, current] of [["public", sourceManifest], ["dist", distManifest]]) {
    for (const script of current?.content_scripts ?? []) {
      const matches = script.matches ?? [];
      if (matches.some(pattern => youtubeHost(pattern) === "youtube-nocookie.com")) {
        youtubeProblems.push(`${label}: youtube-nocookie.com への content script (${(script.js ?? []).join(", ")})`);
      }
      if (label !== "dist" || !matches.some(pattern => youtubeHost(pattern))) continue;
      for (const file of script.js ?? []) {
        const source = await readFile(resolve(root, "dist", file), "utf8").catch(() => undefined);
        if (source === undefined) { youtubeProblems.push(`${file} (読み取り失敗)`); continue; }
        for (const api of mediaCaptureApis) if (source.includes(api)) youtubeProblems.push(`${file} (${api})`);
      }
    }
  }
  check("YouTube の音声取得", Boolean(sourceManifest && distManifest) && youtubeProblems.length === 0,
    youtubeProblems.join(", ") || "youtube.com・youtube-nocookie.com で captureStream・createMediaElementSource・埋め込みへの注入なし");
  for (const group of ["permissions", "host_permissions", "optional_host_permissions"]) {
    write(`${group} = ${JSON.stringify(manifest?.[group] ?? [])}`);
    for (const permission of manifest?.[group] ?? []) {
      if (!listing?.split(/\r?\n/).some((line) => line.includes(permission))) {
        warn(`docs/store/LISTING.md に ${permission} の権限説明がありません`);
      }
    }
  }
  if (version) {
    const archive = zipPath(root, version);
    try {
      const info = await stat(archive);
      check("ZIP サイズ", info.isFile() && info.size > 0 && info.size <= maxZipBytes,
        `${info.size} bytes (上限 ${maxZipBytes} bytes)`);
    } catch (error) {
      check("ZIP サイズ", false, error.code === "ENOENT" ? "未作成です。just package 後に再実行してください" : "ZIP を読み取れません");
    }
  } else {
    check("ZIP サイズ", false, "バージョンが不正なため ZIP を特定できません");
  }
  const ok = checks.every((result) => result.ok);
  write(`${ok ? "合格" : "失敗"} — ${checks.filter((result) => result.ok).length}/${checks.length} 項目、警告 ${warnings.length} 件`);
  return { ok, checks, warnings };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runReleaseChecks();
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    console.error(`リリース前チェック失敗 — ${error.message}`);
    process.exitCode = 1;
  }
}
