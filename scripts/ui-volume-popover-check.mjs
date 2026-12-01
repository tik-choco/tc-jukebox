import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connect, evaluate, until } from "./ui-cdp.mjs";

const [chromePath = "C:/Program Files/Google/Chrome/Application/chrome.exe", extensionPath = "dist", widthArg = "960", screenshotArg] = process.argv.slice(2);
const width = Number(widthArg);
assert.ok(Number.isInteger(width) && width > 0, "viewport width must be a positive integer");
const saveScreenshots = screenshotArg === "--screenshots";
const chrome = await realpath(chromePath);
const extension = await realpath(extensionPath);
const output = resolve("ui-screenshots", "volume-popover");
if (saveScreenshots) await mkdir(output, { recursive: true });
const profileRoot = await realpath(".");
const profile = await mkdtemp(join(profileRoot, "tc-jukebox-vol-"));

const browser = spawn(chrome, [
  "--headless", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
  `--user-data-dir=${profile}`, "--no-first-run", "--disable-background-networking",
  "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
  "--host-resolver-rules=MAP * ~NOTFOUND", "about:blank",
], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });

const exited = once(browser, "exit");
void exited.catch(() => {});
const call = connect(browser);
const run = (sessionId, expression) => evaluate(call, sessionId, expression);

try {
  const { id } = await call("Extensions.loadUnpacked", { path: extension });
  const origin = `chrome-extension://${id}`;
  const { targetId: ctrlId } = await call("Target.createTarget", { url: `${origin}/dashboard.html` });
  const { sessionId: ctrlSession } = await call("Target.attachToTarget", { targetId: ctrlId, flatten: true });
  await call("Page.enable", {}, ctrlSession);
  await until(() => run(ctrlSession, "document.readyState === 'complete' && !!document.querySelector('#app')?.children.length"), "dashboard");
  const data = await run(ctrlSession, "chrome.runtime.sendMessage({target:'background',type:'popup-state'})");
  assert.equal(data?.ok, true);

  const { targetId } = await call("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  await call("Page.enable", {}, sessionId);
  await call("Emulation.setDeviceMetricsOverride", { width, height: 720, deviceScaleFactor: 1, mobile: false }, sessionId);
  await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] }, sessionId);
  const frameId = (await call("Page.getFrameTree", {}, sessionId)).frameTree.frame.id;
  await call("Page.setDocumentContent", {
    frameId,
    html: `<!doctype html><html><meta charset="utf-8"><title>Volume popover check</title>
      <body style="margin:0;min-height:100vh;background:linear-gradient(145deg,#e5e2df,#5d686a);font:16px system-ui">
      <p style="margin:24px;padding:16px;background:white;color:#202020;display:inline-block">音量ポップオーバー確認</p></body></html>`,
  }, sessionId);

  const settings = { theme: "standard", appearance: "light", customThemes: [] };
  await run(sessionId, `(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(options) {
      const root = attach.call(this, options);
      if (this.hasAttribute('data-tc-jukebox-player')) globalThis.fixtureRoot = root;
      return root;
    };
    chrome.runtime = { id: 'volume-fixture', getURL: path => path, sendMessage: async () => ({ok:true,playlists:[]}),
      onMessage: {addListener(){}, removeListener(){}},
      connect: () => ({postMessage() {},onMessage:{addListener: listener => globalThis.fixtureReceive = listener},onDisconnect:{addListener(){}}}) };
    chrome.storage = { local: {get: async () => ({settings:${JSON.stringify(settings)}})},
      onChanged: {addListener(){}, removeListener(){}} };
  })()`);

  const overlayBundle = await readFile(join(extension, "overlay.js"), "utf8");
  await run(sessionId, overlayBundle);
  await until(() => run(sessionId, "typeof fixtureReceive === 'function'"), "overlay connection");
  await run(sessionId, `fixtureReceive({ type:'state', overlayUi:{x:120,y:110,minimized:false}, state:${JSON.stringify({
    ...data.state, volume: 65, playing: false, position: 64, duration: 240, queueIndex: 0, queueLength: 2,
    overlayEnabled: true, allSitesEnabled: true,
    current: { track: { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "静かな午後", artist: "ローカルの表示用アーティスト", tags: [] },
      liked: true, likedBy: 1 },
  })} })`);
  await until(() => run(sessionId, "!!fixtureRoot?.querySelector('.player') && !fixtureRoot.querySelector('.player').hidden"), "visible overlay");
  await call("Target.activateTarget", { targetId });
  await run(sessionId, "document.fonts.ready.then(() => new Promise(r => setTimeout(r, 400)))");
  await until(() => run(sessionId, "fixtureRoot.querySelector('.player').getAnimations({ subtree: true }).every(a => a.playState === 'finished')"), "entry animations");

  const readState = () => run(sessionId, `(() => {
    const player = fixtureRoot.querySelector('.player').getBoundingClientRect();
    const collapsible = fixtureRoot.querySelector('.controls .volume-collapsible');
    const mute = collapsible.querySelector('.volume-mute').getBoundingClientRect();
    const rangeEl = collapsible.querySelector('.volume-range');
    const range = rangeEl.getBoundingClientRect();
    const slider = collapsible.querySelector('.volume-slider').getBoundingClientRect();
    const style = getComputedStyle(rangeEl);
    return {
      player: { left: player.left, top: player.top, right: player.right, bottom: player.bottom },
      mute: { left: mute.left, top: mute.top, width: mute.width, height: mute.height },
      range: { left: range.left, top: range.top, right: range.right, bottom: range.bottom, width: range.width, height: range.height },
      slider: { left: slider.left, top: slider.top, width: slider.width, height: slider.height },
      hover: collapsible.matches(':hover'),
      style: { opacity: style.opacity, visibility: style.visibility, position: style.position },
    };
  })()`);

  const initial = await readState();
  const centerX = initial.mute.left + initial.mute.width / 2;
  const centerY = initial.mute.top + initial.mute.height / 2;

  await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: centerX, y: centerY, pointerType: "mouse" }, sessionId);
  await until(async () => {
    const s = await readState();
    return s.style.visibility === "visible" && Number(s.style.opacity) === 1;
  }, "popover visible on hover");

  const samples = [];
  for (let i = 0; i < 20; i++) {
    const s = await readState();
    samples.push({
      t: i * 50,
      mute: s.mute,
      opacity: s.style.opacity,
      visibility: s.style.visibility,
      insidePlayer: s.range.top >= s.player.top && s.range.bottom <= s.player.bottom && s.range.left >= s.player.left && s.range.right <= s.player.right,
    });
    assert.deepEqual(s.mute, initial.mute, `mute button moved at ${i * 50}ms`);
    assert.equal(s.style.visibility, "visible", `popover closed at ${i * 50}ms`);
    assert.equal(s.style.opacity, "1", `popover faded at ${i * 50}ms`);
    assert.equal(s.range.top >= s.player.top, true, "popover overflows top of .player");
    assert.equal(s.range.bottom <= s.player.bottom, true, "popover overflows bottom of .player");
    assert.equal(s.range.left >= s.player.left && s.range.right <= s.player.right, true, "popover overflows horizontally");
    await delay(50);
  }

  const screenshots = [];
  async function screenshot(name) {
    if (!saveScreenshots) return;
    const path = join(output, `${width}-${name}.png`);
    const shot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, sessionId);
    await writeFile(path, Buffer.from(shot.data, "base64"));
    screenshots.push(path);
  }
  await screenshot("hover-button");

  const afterHover = await readState();
  const sliderX = afterHover.slider.left + afterHover.slider.width / 2;
  const sliderY = afterHover.slider.top + afterHover.slider.height / 2;
  const steps = 6;
  for (let step = 1; step <= steps; step++) {
    const x = centerX + ((sliderX - centerX) * step) / steps;
    const y = centerY + ((sliderY - centerY) * step) / steps;
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, sessionId);
    await delay(25);
  }
  await delay(200);
  const onSlider = await readState();
  assert.equal(onSlider.style.visibility, "visible", "popover closed when moving to slider");
  assert.equal(onSlider.style.opacity, "1", "popover faded when moving to slider");
  assert.deepEqual(onSlider.mute, initial.mute, "mute button moved when hovering slider");

  await screenshot("hover-slider");

  console.log(JSON.stringify({
    viewportWidth: width,
    initialMute: initial.mute,
    sampleCount: samples.length,
    allStable: samples.every(s => s.visibility === "visible" && s.opacity === "1" && s.insidePlayer),
    rangeRect: afterHover.range,
    playerRect: afterHover.player,
    onSlider: { visibility: onSlider.style.visibility, opacity: onSlider.style.opacity, mute: onSlider.mute },
    screenshots,
  }, null, 2));
} finally {
  await call("Browser.close").catch(() => {});
  await Promise.race([exited, delay(3000)]);
  if (browser.exitCode === null) browser.kill();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
