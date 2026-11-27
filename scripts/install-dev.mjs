import { spawn, spawnSync } from "node:child_process";
import { constants, accessSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { delimiter, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const browser = process.argv[2] ?? "chrome";
if (!["chrome", "edge"].includes(browser)) {
  console.error("使い方: node scripts/install-dev.mjs [chrome|edge]");
  process.exit(1);
}

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = resolve(root, "dist-dev");
const extensionId = (await readFile(resolve(dist, "dev-extension-id.txt"), "utf8")).trim();
const page = browser === "chrome" ? "chrome://extensions" : "edge://extensions";

function isExecutable(path) {
  try {
    accessSync(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(command) {
  return (process.env.PATH ?? "").split(delimiter)
    .filter(Boolean)
    .map((directory) => resolve(directory, command))
    .find(isExecutable);
}

function copyPath() {
  let commands;
  if (process.platform === "win32") {
    commands = [["clip.exe", []]];
  } else if (process.platform === "darwin") {
    commands = [["pbcopy", []]];
  } else {
    commands = [["wl-copy", []], ["xclip", ["-selection", "clipboard"]]]
      .map(([command, args]) => [findOnPath(command), args])
      .filter(([command]) => command);
  }
  const input = process.platform === "win32" ? Buffer.from("\uFEFF" + dist, "utf16le") : dist;
  return commands.some(([command, args]) => {
    const result = spawnSync(command, args, { input, stdio: ["pipe", "ignore", "ignore"], timeout: 3000 });
    return !result.error && result.status === 0;
  });
}

function findBrowser() {
  if (process.platform === "win32") {
    const relative = browser === "chrome"
      ? "Google/Chrome/Application/chrome.exe"
      : "Microsoft/Edge/Application/msedge.exe";
    return [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
      .filter(Boolean)
      .map((directory) => resolve(directory, relative))
      .find(isExecutable);
  }
  if (process.platform === "darwin") {
    const executable = browser === "chrome"
      ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      : "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
    return isExecutable(executable) ? executable : undefined;
  }
  return findOnPath(browser === "chrome" ? "google-chrome" : "microsoft-edge");
}

console.log(`開発版の絶対パス: ${dist}`);
console.log(copyPath()
  ? "パスをクリップボードにコピーしました。"
  : "クリップボードへのコピーに失敗しました。上のパスを使ってください。");
console.log(`拡張機能 ID: ${extensionId}`);
console.log(`Spotify Redirect URI: https://${extensionId}.chromiumapp.org/spotify`);
console.log("初回のみ: デベロッパーモードを ON →『パッケージ化されていない拡張機能を読み込む』→ コピー済みのパスを貼り付け。2 回目以降は自動で再読み込みされます");

const executable = findBrowser();
if (executable) {
  const launched = await new Promise((resolveLaunch) => {
    const child = spawn(executable, [page], { detached: true, stdio: "ignore" });
    child.once("error", () => resolveLaunch(false));
    child.once("spawn", () => {
      child.unref();
      resolveLaunch(true);
    });
  });
  console.log(launched ? `拡張機能ページを開きました: ${page}` : `ブラウザで開いてください: ${page}`);
} else {
  console.log(`ブラウザで開いてください: ${page}`);
}
