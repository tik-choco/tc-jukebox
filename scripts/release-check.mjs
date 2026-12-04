import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codeProblems, htmlProblems } from "./release-code.mjs";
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

export async function runReleaseChecks({ root = projectRoot, write = console.log } = {}) {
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
  const analysisScripts = manifest?.content_scripts?.filter(script => script.js?.includes("visualizer.js")) ?? [];
  if (analysisScripts.length || sourceManifest?.content_scripts?.some(script => script.js?.includes("visualizer.js"))) {
    const expected = ["https://www.youtube-nocookie.com/embed/*"];
    const valid = analysisScripts.length === 1 && analysisScripts[0].all_frames === true
      && JSON.stringify(analysisScripts[0].matches) === JSON.stringify(expected)
      && listing?.includes("visualizer.js") && listing?.includes("ancestorOrigins")
      && !(manifest.permissions ?? []).some(permission => ["tabs", "tabCapture"].includes(permission))
      && JSON.stringify(sourceManifest?.content_scripts) === JSON.stringify(distManifest?.content_scripts);
    check("ビジュアライザー content script", Boolean(valid), "配置範囲・説明・既存権限を照合");
  }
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
