import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readReleaseVersion, zipPath } from "./release-config.mjs";

const defaultRoot = fileURLToPath(new URL("../", import.meta.url));
const credentialNames = [
  "CWS_CLIENT_ID", "CWS_CLIENT_SECRET", "CWS_REFRESH_TOKEN",
  "CWS_PUBLISHER_ID", "CWS_EXTENSION_ID",
];
const api = "https://chromewebstore.googleapis.com";
class CwsError extends Error {}

export async function loadCredentials(root, env) {
  const envValues = Object.fromEntries(credentialNames.map((name) => [name, env[name]?.trim() ?? ""]));
  if (credentialNames.every((name) => envValues[name])) return envValues;

  let contents = "";
  try {
    contents = await readFile(resolve(root, ".env.cws"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw new CwsError(".env.cws を読み取れません。");
  }
  const fileValues = {};
  for (const line of contents.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (!match) throw new CwsError(".env.cws は KEY=VALUE 形式で記入してください。");
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (credentialNames.includes(match[1])) fileValues[match[1]] = value;
  }
  return Object.fromEntries(credentialNames.map((name) => [name, envValues[name] || fileValues[name] || ""]));
}

function parseArgs(argv) {
  const [action, ...args] = argv;
  if (!["status", "upload", "publish"].includes(action)) {
    throw new CwsError("使い方 node scripts/cws.mjs <status|upload|publish> [--confirm] [--publish-type DEFAULT_PUBLISH|STAGED_PUBLISH] [--deploy-percentage 0..100] [--block-on-warnings]");
  }
  let confirm = false;
  const body = {};
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--confirm") confirm = true;
    else if (action === "publish" && arg === "--block-on-warnings") body.blockOnWarnings = true;
    else if (action === "publish" && arg === "--publish-type") {
      const value = args[++index];
      if (!["DEFAULT_PUBLISH", "STAGED_PUBLISH"].includes(value)) throw new CwsError("--publish-type の値が不正です。");
      body.publishType = value;
    } else if (action === "publish" && arg === "--deploy-percentage") {
      const value = args[++index];
      if (!/^\d{1,3}$/.test(value ?? "") || Number(value) > 100) throw new CwsError("--deploy-percentage は 0..100 の整数です。");
      body.deployInfos = [{ deployPercentage: Number(value) }];
    } else throw new CwsError("不明な引数です。publish オプションは publish のみで使用できます。");
  }
  return { action, confirm, body };
}

async function requestJson(fetchImpl, url, init, label, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal, redirect: "error" });
    if (!response.ok) {
      const status = Number.isInteger(response.status) ? response.status : "error";
      throw new CwsError(`${label} HTTP ${status}。認証・権限・Developer Dashboard を確認してください。`);
    }
    try {
      return await response.json();
    } catch {
      throw new CwsError(`${label} の JSON レスポンスを読み取れません。`);
    }
  } catch (error) {
    if (controller.signal.aborted || error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new CwsError(`${label} がタイムアウトしました。`);
    }
    // Remote response bodies and transport errors can echo request credentials.
    if (error instanceof CwsError) throw error;
    throw new CwsError(`${label} の通信に失敗しました。ネットワーク接続を確認してください。`);
  } finally {
    clearTimeout(timer);
  }
}

function revisionSummary(revision) {
  if (!revision) return "未登録";
  const state = /^[A-Z_]+$/.test(revision.state ?? "") ? revision.state : "UNKNOWN";
  const versions = (revision.distributionChannels ?? [])
    .map((channel) => channel.crxVersion)
    .filter((version) => /^\d+(?:\.\d+){1,3}$/.test(version ?? ""));
  return `${state} / version ${versions.join(", ") || "不明"}`;
}

async function packageVersion(root) {
  try {
    return await readReleaseVersion(root);
  } catch {
    throw new CwsError("リリースの version を確認できません。package.json・package-lock.json・public/manifest.json の一致と形式を確認してください。");
  }
}

/** All network I/O is injectable. Importing this module never makes requests. */
export async function runCws(argv, {
  root = defaultRoot, env = process.env, fetchImpl = globalThis.fetch,
  log = console.log, error = console.error, timeoutMs = 30_000,
} = {}) {
  const sensitive = [];
  const safe = (message) => {
    let value = message;
    for (const secret of sensitive) if (secret) value = value.split(secret).join("[redacted]");
    return value;
  };
  try {
    const { action, confirm, body } = parseArgs(argv);
    if (action !== "status" && !confirm) {
      log(`dry-run ${action}。--confirm 指定時のみ送信します。`);
      log(`${action === "upload" ? "POST /upload/v2" : "POST /v2"}/publishers/{publisherId}/items/{itemId}:${action}`);
      if (action === "upload") {
        const version = await packageVersion(root);
        log(`送信予定 release/tc-jukebox-${version}.zip (application/zip)`);
      } else {
        const publication = body.publishType === "STAGED_PUBLISH" ? "審査へ提出、承認後は公開待機" : "審査へ提出、承認後公開";
        log(`送信予定 ${JSON.stringify(body)} (${publication})`);
      }
      return 0;
    }
    const credentials = await loadCredentials(root, env);
    sensitive.push(...Object.values(credentials));
    const missing = credentialNames.filter((name) => !credentials[name]);
    if (missing.length) {
      error(`不足している値 ${missing.join(", ")}`);
      return 1;
    }
    let zip;
    if (action === "upload") {
      const version = await packageVersion(root);
      try {
        zip = await readFile(zipPath(root, version));
      } catch {
        throw new CwsError("アップロード用 ZIP を読み取れません。node scripts/package.mjs を実行してください。");
      }
    }
    const token = await requestJson(fetchImpl, "https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: credentials.CWS_CLIENT_ID, client_secret: credentials.CWS_CLIENT_SECRET,
        refresh_token: credentials.CWS_REFRESH_TOKEN, grant_type: "refresh_token",
      }),
    }, "OAuth トークン更新", timeoutMs);
    if (typeof token.access_token !== "string" || !token.access_token) throw new CwsError("OAuth レスポンスにアクセストークンがありません。");
    sensitive.push(token.access_token);
    if (token.scope && !token.scope.split(/\s+/).includes("https://www.googleapis.com/auth/chromewebstore")) {
      throw new CwsError("OAuth の chromewebstore スコープが不足しています。");
    }
    const name = `publishers/${encodeURIComponent(credentials.CWS_PUBLISHER_ID)}/items/${encodeURIComponent(credentials.CWS_EXTENSION_ID)}`;
    const method = action === "status" ? "fetchStatus" : action;
    const init = { method: action === "status" ? "GET" : "POST", headers: { Authorization: `Bearer ${token.access_token}` } };
    if (action === "upload") {
      init.headers["Content-Type"] = "application/zip";
      init.body = zip;
    }
    if (action === "publish") {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const result = await requestJson(fetchImpl, `${api}/${action === "upload" ? "upload/" : ""}v2/${name}:${method}`, init, "Chrome Web Store API", timeoutMs);
    if (action === "status") {
      log(safe(`公開中 ${revisionSummary(result.publishedItemRevisionStatus)}`));
      log(safe(`審査・提出状況 ${revisionSummary(result.submittedItemRevisionStatus)}`));
      log(safe(`アップロード状況 ${/^[A-Z_]+$/.test(result.lastAsyncUploadState ?? "") ? result.lastAsyncUploadState : "未記録"}`));
      if (result.takenDown || result.warned) log("ポリシー通知あり。Developer Dashboard を確認してください。");
    } else {
      const state = action === "upload" ? result.uploadState : result.state;
      if (action === "upload" && !["SUCCEEDED", "IN_PROGRESS", "UPLOAD_IN_PROGRESS"].includes(state)) {
        throw new CwsError("アップロードが成功しませんでした。status と Developer Dashboard で原因を確認してから再実行してください。");
      }
      if (action === "publish" && !["PENDING_REVIEW", "STAGED", "PUBLISHED", "PUBLISHED_TO_TESTERS"].includes(state)) {
        throw new CwsError("提出が成功しませんでした。status と Developer Dashboard で審査・提出状況を確認してください。");
      }
      log(safe(`${action} 完了 ${/^[A-Z_]+$/.test(state ?? "") ? state : "UNKNOWN"}`));
      if (action === "upload" && ["IN_PROGRESS", "UPLOAD_IN_PROGRESS"].includes(state)) log("アップロード処理中です。status で完了を確認してから publish を実行してください。");
      if (result.warningInfo?.warnings?.length) log("警告あり。Developer Dashboard を確認してください。");
    }
    return 0;
  } catch (cause) {
    // Only controlled errors are emitted. Local I/O errors may include sensitive paths.
    const message = cause instanceof CwsError ? cause.message : "CWS コマンドを実行できません。ローカルの設定ファイルを確認してください。";
    error(safe(message));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runCws(process.argv.slice(2));
}
