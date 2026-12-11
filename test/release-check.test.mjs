import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { runReleaseChecks, youtubeHost } from "../scripts/release-check.mjs";

const roots = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(resolve(tmpdir(), "tc-jukebox-check-"));
  roots.push(root);
  await Promise.all(["public", "dist", "docs/store", "release"].map((dir) => mkdir(resolve(root, dir), { recursive: true })));
  const manifest = {
    version: "0.1.0", permissions: ["storage"], host_permissions: ["https://example.invalid/*"],
    optional_host_permissions: ["https://*/*"],
    content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
  };
  await Promise.all([
    writeFile(resolve(root, "package.json"), JSON.stringify({ version: "0.1.0" })),
    writeFile(resolve(root, "package-lock.json"), JSON.stringify({ version: "0.1.0", packages: { "": { version: "0.1.0" } } })),
    writeFile(resolve(root, "public/manifest.json"), JSON.stringify(manifest)),
    writeFile(resolve(root, "dist/manifest.json"), JSON.stringify(manifest)),
    writeFile(resolve(root, "dist/background.js"), 'const url = "https://example.invalid/data"; fetch(url);'),
    writeFile(resolve(root, "PRIVACY.md"), "Privacy"),
    writeFile(resolve(root, "docs/store/LISTING.md"), "storage stores settings\nhttps://example.invalid/* accesses data\nhttps://*/* supports optional access\n"),
    writeFile(resolve(root, "release/tc-jukebox-0.1.0.zip"), "fixture archive"),
  ]);
  return root;
}

const run = (root) => runReleaseChecks({ root, write() {} });
const failed = (result) => result.checks.filter((check) => !check.ok).map((check) => check.name);
async function changeManifest(root, file, change) {
  const path = resolve(root, file);
  const manifest = JSON.parse(await readFile(path, "utf8"));
  change(manifest);
  await writeFile(path, JSON.stringify(manifest));
}

describe("release checks", () => {
  it("recognizes match patterns that reach YouTube pages and embeds", () => {
    expect(youtubeHost("https://www.youtube-nocookie.com/embed/*")).toBe("youtube-nocookie.com");
    expect(youtubeHost("*://*.youtube-nocookie.com/*")).toBe("youtube-nocookie.com");
    expect(youtubeHost("https://www.youtube.com/*")).toBe("youtube.com");
    expect(youtubeHost("https://music.youtube.com/*")).toBe("youtube.com");
    expect(youtubeHost("<all_urls>")).toBe("youtube.com");
    expect(youtubeHost("https://*/*")).toBe("youtube.com");
    expect(youtubeHost("https://open.spotify.com/*")).toBeUndefined();
    expect(youtubeHost("https://notyoutube.com/*")).toBeUndefined();
  });

  it("accepts YouTube content scripts that do not capture audio", async () => {
    const root = await fixture();
    for (const file of ["public/manifest.json", "dist/manifest.json"]) {
      await changeManifest(root, file, manifest => {
        manifest.content_scripts = [{ matches: ["https://www.youtube.com/*"], js: ["youtube.js"] }];
      });
    }
    await writeFile(resolve(root, "dist/youtube.js"), "document.querySelector('video')?.play();");
    const result = await run(root);
    expect(result.ok).toBe(true);
    expect(result.checks.find((check) => check.name === "YouTube の音声取得").ok).toBe(true);
  });

  it.each(["captureStream", "createMediaElementSource"])("rejects %s in content scripts on YouTube", async (api) => {
    const root = await fixture();
    for (const file of ["public/manifest.json", "dist/manifest.json"]) {
      await changeManifest(root, file, manifest => {
        manifest.content_scripts = [{ matches: ["https://www.youtube.com/*"], js: ["youtube.js"] }];
      });
    }
    await writeFile(resolve(root, "dist/youtube.js"), `const media = document.querySelector('video'); media.${api}();`);
    expect(failed(await run(root))).toContain("YouTube の音声取得");
  });

  it.each(["public/manifest.json", "dist/manifest.json"])("rejects content script injection into YouTube embeds in %s", async (file) => {
    const root = await fixture();
    await writeFile(resolve(root, "dist/visualizer.js"), "void 0;");
    await changeManifest(root, file, manifest => {
      manifest.content_scripts = [{ matches: ["https://www.youtube-nocookie.com/embed/*"], js: ["visualizer.js"], all_frames: true }];
    });
    expect(failed(await run(root))).toContain("YouTube の音声取得");
  });

  it("checks the shipped manifest for YouTube embed injection", async () => {
    const manifest = JSON.parse(await readFile(new URL("../public/manifest.json", import.meta.url), "utf8"));
    const scripts = manifest.content_scripts ?? [];
    expect(scripts.flatMap((script) => script.matches).filter((pattern) => youtubeHost(pattern) === "youtube-nocookie.com")).toEqual([]);
    expect(scripts.flatMap((script) => script.js)).not.toContain("visualizer.js");
  });
  it("accepts production fixtures and reports archive size and permissions", async () => {
    const root = await fixture();
    await writeFile(resolve(root, "dist/background.js"), 'const text = `Function(${1})`; const url = "https://example.invalid/data"; fetch(url); // eval("dummy")');
    const output = [];
    const result = await runReleaseChecks({ root, write: (line) => output.push(line) });
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.checks.find((check) => check.name === "ZIP サイズ").detail).toContain("15 bytes");
    expect(output.some((line) => line.startsWith("optional_host_permissions ="))).toBe(true);
  });

  it("reports the Spotify-disabled variant and rejects leftover Spotify hosts or an embedded Client ID", async () => {
    const root = await fixture();
    const output = [];
    const result = await runReleaseChecks({ root, write: (line) => output.push(line), env: {} });
    expect(output).toContain("Spotify 連携: 無効ビルド (Spotify なし)");
    expect(result.checks.find((check) => check.name === "Spotify 無効ビルド").ok).toBe(true);

    await changeManifest(root, "dist/manifest.json", manifest => {
      manifest.host_permissions.push("https://api.spotify.com/*");
    });
    expect(failed(await runReleaseChecks({ root, write() {}, env: {} }))).toContain("Spotify 無効ビルド");

    const embedded = await fixture();
    await writeFile(resolve(embedded, "dist/background.js"),
      'const id = typeof "00000000000000000000000000000000" === "undefined" ? "" : "00000000000000000000000000000000";');
    expect(failed(await runReleaseChecks({ root: embedded, write() {}, env: {} }))).toContain("Spotify 無効ビルド");
    const configured = await fixture();
    await writeFile(resolve(configured, "dist/background.js"), 'const id = "DUMMY_SPOTIFY_CLIENT_ID_FOR_TEST";');
    expect(failed(await runReleaseChecks({ root: configured, write() {}, env: { TCJB_SPOTIFY_CLIENT_ID: "DUMMY_SPOTIFY_CLIENT_ID_FOR_TEST" } })))
      .toContain("Spotify 無効ビルド");
  });

  it("does not apply the Spotify-free checks to an enabled build", async () => {
    const root = await fixture();
    await changeManifest(root, "dist/manifest.json", manifest => {
      manifest.permissions.push("identity");
      manifest.host_permissions.push("https://api.spotify.com/*");
    });
    const output = [];
    const result = await runReleaseChecks({ root, write: (line) => output.push(line), env: {} });
    expect(output).toContain("Spotify 連携: 有効ビルド");
    expect(result.checks.some((check) => check.name === "Spotify 無効ビルド")).toBe(false);
  });

  it("rejects YouTube search URLs in the built extension", async () => {
    const root = await fixture();
    await writeFile(resolve(root, "dist/background.js"), 'fetch("https://www.youtube.com/results?search_query=song");');
    expect(failed(await run(root))).toContain("YouTube 検索 URL");
  });

  it("fails every required missing document and warns about unexplained permissions", async () => {
    const root = await fixture();
    await Promise.all(["PRIVACY.md", "docs/store/LISTING.md"].map((file) => rm(resolve(root, file))));
    const result = await run(root);
    expect(failed(result)).toEqual(["PRIVACY.md", "docs/store/LISTING.md"]);
    expect(result.warnings).toHaveLength(3);
  });

  it.each(["public/manifest.json", "dist/manifest.json"])("rejects version drift, key and changed CSP in %s", async (file) => {
    const root = await fixture();
    await changeManifest(root, file, (manifest) => {
      manifest.version = "0.2.0";
      manifest.key = "dummy-key";
      manifest.content_security_policy.extension_pages = "script-src 'self' https://example.invalid";
    });
    const result = await run(root);
    expect(result.ok).toBe(false);
    expect(failed(result)).toContain(file.startsWith("public") ? "バージョン一致" : "dist manifest");
    expect(failed(result)).toContain("manifest key");
    expect(failed(result)).toContain("CSP");
  });

  it.each(["dev-build.json", "nested/dev-extension-id.txt"])("rejects development artifact %s", async (file) => {
    const root = await fixture();
    await mkdir(resolve(root, "dist/nested"));
    await writeFile(resolve(root, "dist", file), "dummy");
    expect(failed(await run(root))).toContain("開発用ファイル");
  });

  it.each(["dev-reload", "__DEV__", "dev-build.json"])("rejects development code %s", async (code) => {
    const root = await fixture();
    await writeFile(resolve(root, "dist/background.js"), `console.log('${code}');`);
    expect(failed(await run(root))).toContain("開発用コード");
  });

  it.each([
    'import "https://example.invalid/code.js";',
    'import code from "https://example.invalid/code.js";',
    'export { code } from "https://example.invalid/code.js";',
    'import("https://example.invalid/code.js");',
    'importScripts("https://example.invalid/code.js");',
    'eval("dummy");', '(0, eval)("dummy");', 'globalThis["eval"]("dummy");',
    'new Function("return 1");', 'Function("return 1");', 'setTimeout("dummy", 1);',
    'import(\n"https://example.invalid/code.js"\n);', 'eval?.("dummy");',
    'import "https:\\x2f\\x2fexample.invalid/code.js";',
    'import { value }\nfrom "https://example.invalid/code.js";',
    'import(`https://${host}/code.js`);', 'eval.call(null, "dummy");',
    'import("https:" + "//example.invalid/module.js");',
    'import(path);', 'import(`./${name}.js`);', 'import("//example.invalid/code.js");',
    'import("bare-package");',
    'import("data:text/javascript,export default 1");',
    'importScripts("https:" + "//example.invalid/module.js");',
    'importScripts("./local.js", remote);',
    'chrome.scripting.executeScript({ target: { tabId: 1 }, files: ["https://example.invalid/code.js"] });',
    'chrome.scripting.executeScript({ target: { tabId: 1 }, files: [path] });',
    'chrome.scripting.executeScript({ target: { tabId: 1 }, func: "https://example.invalid/code.js" });',
    'chrome.scripting.executeScript({ target: { tabId: 1 }, code: remote });',
    'chrome.scripting.executeScript(options);',
    'chrome.scripting.executeScript({ ...options, func: () => 1 });',
    'const func = "https://example.invalid/code.js"; chrome.scripting.executeScript({func});',
    'const files = ["local.js"]; files[0] = remote; chrome.scripting.executeScript({files});',
    'const options = {files: ["local.js"]}; options.files = remote; chrome.scripting.executeScript(options);',
    'let func = () => 1; func = remote; chrome.scripting.executeScript({func});',
    'function func() {} func = remote; chrome.scripting.executeScript({func});',
    'const func = () => 1; chrome.scripting.executeScript({func});',
  ])("rejects remote execution or eval in %s", async (code) => {
    const root = await fixture();
    await writeFile(resolve(root, "dist/background.js"), code);
    expect(failed(await run(root))).toContain("リモートコード・eval");
  });

  it.each([
    'import("./local.js"); import("/module.js", { with: { type: "json" } });',
    'importScripts("worker.js", "./another.js");',
    'chrome.scripting.executeScript({ target: { tabId: 1 }, files: ["content.js"] });',
    'chrome.scripting.executeScript({ target: { tabId: 1 }, func: (url) => fetch(url), args: ["https://example.invalid/data"] });',
    'chrome.scripting.executeScript({func: function(url) { return fetch(url); }, args: ["https://example.invalid/data"]});',
  ])("accepts bundled execution in %s", async (code) => {
    const root = await fixture();
    await writeFile(resolve(root, "dist/background.js"), code);
    expect(failed(await run(root))).toEqual([]);
  });

  it.each([
    '<script src="https://example.invalid/code.js"></script>',
    "<SCRIPT SRC='http://example.invalid/code.js'></SCRIPT>",
    '<script src=//example.invalid/code.js></script>',
    '<script src="https&#58;//example.invalid/code.js"></script>',
    '<script type="module">import("https:" + "//example.invalid/code.js");</script>',
    '<script>new Function("dummy");</script>',
    '<base href="https://example.invalid/"><script src="local.js"></script>',
    '<script type="importmap">{"imports":{"./local.js":"https://example.invalid/code.js"}}</script>',
    '<script type="importmap">{"scopes":{"./nested/":{"./local.js":"https://example.invalid/code.js"}}}</script>',
    '<script type="importmap">{"imports":{"./local.js":"bare-name"}}</script>',
    '<script type="importmap">{"imports":[]}</script>',
    '<script type="importmap">{invalid}</script>',
  ])("rejects remote execution in HTML %s", async (html) => {
    const root = await fixture();
    await writeFile(resolve(root, "dist/page.html"), html);
    expect(failed(await run(root))).toContain("リモートコード・eval");
  });

  it("accepts local HTML scripts and ignores comments and JSON data", async () => {
    const root = await fixture();
    await writeFile(resolve(root, "dist/page.html"), '<!-- <script src="https://example.invalid/code.js"></script> --><script src="./background.js"></script><script type="application/json">{"code":"eval()"}</script>');
    expect(failed(await run(root))).toEqual([]);
  });

  it("accepts local import mappings and null blocks in global and scoped maps", async () => {
    const root = await fixture();
    await writeFile(resolve(root, "dist/page.html"), '<script type="importmap">{"imports":{"./local.js":"./background.js","blocked":null},"scopes":{"/nested/":{"dep":"../background.js","blocked":null}}}</script><script type="module">import("./local.js");</script>');
    expect(failed(await run(root))).toEqual([]);
  });

  it("fails when production dist is missing", async () => {
    const root = await fixture();
    await rm(resolve(root, "dist"), { recursive: true });
    const result = await run(root);
    expect(failed(result)).toContain("dist manifest");
    expect(failed(result)).toContain("開発用ファイル");
    expect(failed(result)).toContain("リモートコード・eval");
  });

  it("rejects absent and empty ZIP archives", async () => {
    const root = await fixture();
    const archive = resolve(root, "release/tc-jukebox-0.1.0.zip");
    await rm(archive);
    const result = await run(root);
    expect(result.ok).toBe(false);
    expect(failed(result)).toContain("ZIP サイズ");
    await writeFile(archive, "");
    expect(failed(await run(root))).toContain("ZIP サイズ");
  });
});
