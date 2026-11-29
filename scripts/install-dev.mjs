import { spawn, spawnSync } from "node:child_process";
import { constants, accessSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { delimiter, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

export const browsers = {
  chrome: {
    page: "chrome://extensions",
    windows: "Google/Chrome/Application/chrome.exe",
    mac: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    linux: ["google-chrome"],
  },
  edge: {
    page: "edge://extensions",
    windows: "Microsoft/Edge/Application/msedge.exe",
    mac: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    linux: ["microsoft-edge"],
  },
  brave: {
    page: "brave://extensions",
    windows: "BraveSoftware/Brave-Browser/Application/brave.exe",
    mac: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    linux: ["brave-browser", "brave"],
  },
};

function isExecutable(path, platform = process.platform, access = accessSync) {
  try {
    access(path, platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(command) {
  return (process.env.PATH ?? "").split(delimiter)
    .filter(Boolean)
    .map((directory) => resolve(directory, command))
    .find((path) => isExecutable(path));
}

function copyPath(dist) {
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

export function findBrowser(browser, {
  platform = process.platform,
  env = process.env,
  access = accessSync,
} = {}) {
  if (!Object.hasOwn(browsers, browser)) return undefined;
  const target = browsers[browser];
  const paths = platform === "win32" ? win32 : posix;
  let candidates;
  if (platform === "win32") {
    candidates = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA]
      .filter(Boolean)
      .map((directory) => paths.resolve(directory, target.windows));
  } else if (platform === "darwin") {
    candidates = [target.mac];
  } else {
    const directories = (env.PATH ?? "").split(paths.delimiter).filter(Boolean);
    candidates = target.linux.flatMap((command) => directories.map((directory) => paths.resolve(directory, command)));
  }
  return candidates.find((candidate) => isExecutable(candidate, platform, access));
}

async function main() {
  const browser = process.argv[2] ?? "chrome";
  if (!Object.hasOwn(browsers, browser)) {
    console.error(`使い方: node scripts/install-dev.mjs [${Object.keys(browsers).join("|")}]`);
    process.exitCode = 1;
    return;
  }
  const root = fileURLToPath(new URL("../", import.meta.url));
  const dist = resolve(root, "dist-dev");
  const extensionId = (await readFile(resolve(dist, "dev-extension-id.txt"), "utf8")).trim();
  const page = browsers[browser].page;

  console.log(`開発版の絶対パス: ${dist}`);
  console.log(copyPath(dist)
    ? "パスをクリップボードにコピーしました。"
    : "クリップボードへのコピーに失敗しました。上のパスを使ってください。");
  console.log(`拡張機能 ID: ${extensionId}`);
  console.log(`Spotify Redirect URI: https://${extensionId}.chromiumapp.org/spotify`);
  console.log("初回のみ: デベロッパーモードを ON →『パッケージ化されていない拡張機能を読み込む』→ コピー済みのパスを貼り付け。2 回目以降は自動で再読み込みされます");

  const executable = findBrowser(browser);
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
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
