import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { connect, evaluate, until } from "./ui-cdp.mjs";

const [chromePath, extensionPath = "dist"] = process.argv.slice(2);
assert.ok(chromePath, "Usage: node scripts/ui-beat-lock-screenshots.mjs <chrome.exe> [dist]");
const chrome = await realpath(chromePath);
const extension = await realpath(extensionPath);
const output = resolve("ui-screenshots", "beat-lock");
await mkdir(output, { recursive: true });
const profileRoot = await realpath(tmpdir());
const profile = await mkdtemp(join(profileRoot, "tc-jukebox-beat-lock-"));
const browser = spawn(chrome, ["--headless", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
  `--user-data-dir=${profile}`, "--no-first-run", "--disable-background-networking",
  "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
  "--host-resolver-rules=MAP * ~NOTFOUND", "about:blank"],
{ stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
const exited = once(browser, "exit");
void exited.catch(() => {});
const call = connect(browser);
const run = (sessionId, expression) => evaluate(call, sessionId, expression);

// Like ui-visualizer-screenshots.mjs, supply local numeric frames to the real
// dashboard subscriber. The disposable profile cannot contact music services.
function installFixture(base) {
  const track = { id: "yt:beatlock001", youtubeId: "beatlock001", title: "ビートロック — ローカル解析フレーム",
    artist: "スクリーンショット用の表示データ", tags: [] };
  let state = { ...base.state, playing: true, position: 64, duration: 240, volume: 65, muted: false,
    current: { track, liked: false, likedBy: 0 }, queueIndex: 0, queueLength: 1,
    output: "local", playbackTarget: "panel", needsGesture: false };
  const send = chrome.runtime.sendMessage.bind(chrome.runtime);
  const connect = chrome.runtime.connect.bind(chrome.runtime);
  chrome.runtime.sendMessage = request => {
    if (request.type === "popup-state") return Promise.resolve({ ...base, state });
    if (request.type === "queue-state") return Promise.resolve({ ok: true, queue: [track], queueIndex: 0, revision: "fixture" });
    return send(request);
  };
  chrome.runtime.connect = options => {
    if (!["popup", "visualizer"].includes(options?.name)) return connect(options);
    const listeners = new Set();
    let frame = 0;
    let timer;
    const notify = () => {
      if (options.name === "popup") {
        listeners.forEach(listener => listener({ type: "state", state }));
        return;
      }
      const pulse = frame % 15 < 2;
      const band = Math.floor(frame / 15) % 3;
      const values = Array.from({ length: 164 }, (_, index) => index >= 36 ? 128 : 0);
      for (let index = 0; index < 3; index++) values[index] = pulse ? (band === index ? 240 : 150) : 20;
      values[3] = pulse ? 255 : 0;
      for (let index = 0; index < 32; index++) values[4 + index] = values[Math.min(2, Math.floor(index / 11))];
      frame++;
      listeners.forEach(listener => listener({ type: "visualizer-frame", values }));
    };
    if (options.name === "visualizer") timer = setInterval(notify, 1000 / 30);
    return { postMessage() { queueMicrotask(notify); }, disconnect() { clearInterval(timer); listeners.clear(); },
      onMessage: { addListener(listener) { listeners.add(listener); queueMicrotask(notify); } },
      onDisconnect: { addListener() {} } };
  };
}

const errors = [];
async function sweep(sessionId) {
  const rect = await run(sessionId, `(() => {
    const rect = document.querySelector('.beat-lock').getBoundingClientRect();
    return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  })()`);
  const point = (column, row) => ({ x: rect.x + (.01 + column * .98) * rect.width,
    y: rect.y + (.01 + row / 12 * .98) * rect.height });
  await call("Input.dispatchMouseEvent", { type: "mousePressed", ...point(0, 0), button: "left", buttons: 1, clickCount: 1 }, sessionId);
  for (let row = 0; row <= 12; row++) {
    for (const column of row % 2 ? [1, 0] : [0, 1]) {
      await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...point(column, row), button: "left", buttons: 1 }, sessionId);
    }
  }
  return point(1, 12);
}
try {
  await call("Browser.getVersion");
  const { id } = await call("Extensions.loadUnpacked", { path: extension });
  const { targetId } = await call("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  await call("Page.enable", {}, sessionId);
  await call("Runtime.enable", {}, sessionId);
  call.on("Runtime.exceptionThrown", (event, source) => {
    if (source === sessionId) errors.push(event.exceptionDetails.text);
  });
  await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await call("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: "no-preference" },
  ] }, sessionId);
  const url = `chrome-extension://${id}/dashboard.html`;
  await call("Page.navigate", { url }, sessionId);
  await until(() => run(sessionId, "document.readyState === 'complete' && !!document.querySelector('#app')?.children.length"), "dashboard");
  assert.equal((await run(sessionId, "chrome.runtime.sendMessage({target:'background',type:'consent-update',global:'off',autoImport:false,allSites:false})"))?.ok, true);
  const base = await run(sessionId, "chrome.runtime.sendMessage({target:'background',type:'popup-state'})");
  assert.ok(base?.ok && base.state && base.settings);
  await call("Page.addScriptToEvaluateOnNewDocument", { source: `(${installFixture})(${JSON.stringify(base)})` }, sessionId);
  await call("Page.navigate", { url }, sessionId);
  await until(() => run(sessionId, "!!document.querySelector('.dashboard-player-bar button[aria-label=\"再生中の画面を開く\"]')"), "fixture player bar");
  await run(sessionId, "document.querySelector('.dashboard-player-bar button[aria-label=\"再生中の画面を開く\"]').click()");
  await until(() => run(sessionId, "!!document.querySelector('.now-playing')"), "Now Playing");
  await run(sessionId, "[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'ビジュアライザー').click()");
  await until(() => run(sessionId, "document.querySelector('.visualizer')?.dataset.audio === 'available'"), "numeric analysis frames");
  for (const theme of ["standard", "neon"]) {
    await run(sessionId, `chrome.storage.local.get('settings').then(({settings}) => chrome.storage.local.set({settings:{...settings,theme:${JSON.stringify(theme)},appearance:'dark'}}))`);
    await until(() => run(sessionId, `document.documentElement.dataset.theme === ${JSON.stringify(theme)}`), theme);
    await run(sessionId, "[...document.querySelectorAll('.visualizer button')].find(button => button.textContent.trim() === 'ミニゲーム').click()");
    await until(() => run(sessionId, "!!document.querySelector('.beat-lock-canvas')"), "Beat Lock overlay");
    await run(sessionId, "document.querySelector('.beat-lock').focus(); document.querySelector('.visualizer').scrollIntoView({block:'center'}); new Promise(resolve => setTimeout(resolve, 2000))");
    await call("Input.dispatchKeyEvent", { type: "keyDown", key: "?", code: "Slash", modifiers: 8, text: "?", windowsVirtualKeyCode: 191 }, sessionId);
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: "?", code: "Slash", modifiers: 8, windowsVirtualKeyCode: 191 }, sessionId);
    await until(() => run(sessionId, "!!document.querySelector('dialog.player-shortcuts[open]')"), "keyboard shortcuts dialog");
    await call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
    await until(() => run(sessionId, "!document.querySelector('dialog.player-shortcuts') && document.activeElement === document.querySelector('.beat-lock')"), "Escape closes help and restores game focus");
    await call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32 }, sessionId);
    await run(sessionId, "new Promise(resolve => setTimeout(resolve, 700))");
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 }, sessionId);
    const release = await sweep(sessionId);
    await call("Input.dispatchMouseEvent", { type: "mouseReleased", ...release, button: "left", buttons: 0, clickCount: 1 }, sessionId);
    await until(() => run(sessionId, "Number(document.querySelector('.beat-lock-score')?.textContent.replaceAll(',', '')) > 0"), "scored pointer volley");
    await until(() => run(sessionId, `chrome.storage.local.get('beatLockHighScore').then(({beatLockHighScore}) =>
      beatLockHighScore >= Number(document.querySelector('.beat-lock-score')?.textContent.replaceAll(',', '')))`), "saved high score");
    await run(sessionId, "new Promise(resolve => setTimeout(resolve, 600))");
    const lastPointer = await sweep(sessionId);
    await run(sessionId, "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    const details = await run(sessionId, `(() => {
      const canvas = document.querySelector('.beat-lock-canvas');
      return { canvas: [canvas.width, canvas.height], background: document.querySelector('.visualizer-stage > canvas').dataset.renderer,
        theme: document.documentElement.dataset.theme, score: document.querySelector('.beat-lock-score')?.textContent };
    })()`);
    assert.ok(details.canvas.every(value => value > 0));
    assert.equal(details.background, "webgl2");
    assert.equal(details.theme, theme);
    const { data } = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, sessionId);
    const bytes = Buffer.from(data, "base64");
    const path = join(output, `${theme}.png`);
    await writeFile(path, bytes);
    const dimensions = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    console.log(`${path} (${dimensions.join(" × ")}); background ${details.background}; game canvas ${details.canvas.join(" × ")}; score ${details.score}`);
    await call("Input.dispatchMouseEvent", { type: "mouseReleased", ...lastPointer, button: "left", buttons: 0, clickCount: 1 }, sessionId);
    await call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
    await until(() => run(sessionId, "!document.querySelector('.beat-lock')"), "Escape closes game");
  }
  assert.deepEqual(errors, [], "Beat Lock raised a runtime exception");
  console.log("Captured both themes with the production WebGL background and Beat Lock overlay; keyboard holding, release and help/game Escape checked; no runtime exceptions.");
} finally {
  await call("Browser.close").catch(() => browser.kill());
  await exited.catch(() => {});
  const target = await realpath(profile);
  assert.ok(target === profile && dirname(target) === profileRoot && basename(target).startsWith("tc-jukebox-beat-lock-"));
  await rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
