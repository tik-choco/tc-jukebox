import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [chromePath, extensionPath = "dist-dev"] = process.argv.slice(2);
if (!chromePath) throw new Error("Usage: node scripts/smoke-offscreen-audio.mjs <chrome.exe> [extension directory]");
const chrome = await realpath(chromePath);
const extension = await realpath(extensionPath);

function connect(child) {
  let id = 0;
  let buffer = "";
  const pending = new Map();
  child.stdio[3].on("error", () => {});
  child.stdio[4].setEncoding("utf8").on("data", chunk => {
    buffer += chunk;
    let separator;
    while ((separator = buffer.indexOf("\0")) !== -1) {
      const frame = JSON.parse(buffer.slice(0, separator));
      buffer = buffer.slice(separator + 1);
      pending.get(frame.id)?.(frame);
    }
  });
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const command = ++id;
    const timeout = setTimeout(() => {
      pending.delete(command);
      reject(new Error(`DevTools timed out on ${method}`));
    }, 10_000);
    pending.set(command, ({ result, error }) => {
      clearTimeout(timeout);
      pending.delete(command);
      if (error) reject(new Error(`${method}: ${error.message}`));
      else resolve(result);
    });
    child.stdio[3].write(JSON.stringify({ id: command, method, params, sessionId }) + "\0");
  });
}

async function until(check, description) {
  const deadline = Date.now() + 10_000;
  do {
    const value = await check();
    if (value) return value;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}

// Run inside the extension origin so the production loader reads the fixture from IndexedDB.
async function putSineWave() {
  const rate = 8_000;
  const samples = rate * 4;
  const bytes = new Uint8Array(44 + samples * 2);
  const header = new DataView(bytes.buffer);
  const label = (offset, text) => bytes.set(new TextEncoder().encode(text), offset);
  label(0, "RIFF"); header.setUint32(4, bytes.length - 8, true);
  label(8, "WAVEfmt "); header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); header.setUint16(22, 1, true);
  header.setUint32(24, rate, true); header.setUint32(28, rate * 2, true);
  header.setUint16(32, 2, true); header.setUint16(34, 16, true);
  label(36, "data"); header.setUint32(40, samples * 2, true);
  for (let sample = 0; sample < samples; sample++) {
    header.setInt16(44 + sample * 2, Math.round(8_000 * Math.sin(2 * Math.PI * 440 * sample / rate)), true);
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hash = Array.from(digest, value => value.toString(16).padStart(2, "0")).join("");
  const partId = `f:${hash}`;
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("tc-jukebox-parts", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("parts");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction("parts", "readwrite");
      transaction.objectStore("parts").put(bytes, partId);
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
  const id = `ai:${hash}`;
  const now = Date.now();
  await chrome.storage.local.set({ aiSongs: { items: { [id]: { id, partId, title: "440 Hz WAV fixture",
    bytes: bytes.length, mime: "audio/wav", prompt: "", model: "", createdAt: now, updatedAt: now,
    visibility: "private" } }, deleted: {} },
  consent: { version: 1, decidedAt: now, global: "off", autoImport: false, allSites: false } });
  return id;
}

const profileRoot = await realpath(tmpdir());
const profile = await mkdtemp(join(profileRoot, "tc-jukebox-chrome-"));
const browser = spawn(chrome, ["--headless", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
  `--user-data-dir=${profile}`, "--no-first-run", "--disable-background-networking",
  "--host-resolver-rules=MAP * ~NOTFOUND", "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
const exited = once(browser, "exit");
void exited.catch(() => {});
const call = connect(browser);

async function evaluate(sessionId, expression) {
  const { result, exceptionDetails } = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

async function openPage(url) {
  const { targetId } = await call("Target.createTarget", { url });
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  await until(() => evaluate(sessionId, "!!globalThis.chrome?.runtime?.id && document.readyState === 'complete'"), url)
    .catch(async error => {
      const state = await evaluate(sessionId, "({ url: location.href, title: document.title, ready: document.readyState })");
      throw new Error(`${error.message}: ${JSON.stringify(state)}`);
    });
  return sessionId;
}

try {
  const { product } = await call("Browser.getVersion");
  const { id } = await call("Extensions.loadUnpacked", { path: extension });
  const origin = `chrome-extension://${id}`;
  const dashboard = `${origin}/dashboard.html`;
  const page = await openPage(dashboard);
  const songId = await evaluate(page, `(${putSineWave})()`);
  await call("ServiceWorker.enable", {}, page);
  await call("ServiceWorker.stopAllWorkers", {}, page);
  await until(async () => {
    const { targetInfos } = await call("Target.getTargets");
    return !targetInfos.some(target => target.type === "service_worker" && target.url === `${origin}/background.js`);
  }, "service worker to stop before reading seeded storage");
  await call("ServiceWorker.disable", {}, page);
  const getOffscreen = async () => (await evaluate(page, `chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [${JSON.stringify(`${origin}/offscreen.html`)}] })`))[0];
  const send = (session, message) => evaluate(session, `chrome.runtime.sendMessage(${JSON.stringify({ target: "background", ...message })})`);
  const popup = await openPage(`${origin}/popup.html`);
  await evaluate(page, `(() => {
    globalThis.visualizerFrames = [];
    globalThis.visualizerUnavailable = 0;
    globalThis.visualizerPort = chrome.runtime.connect({ name: 'visualizer' });
    visualizerPort.onMessage.addListener(message => {
      if (message.type === 'visualizer-frame') visualizerFrames.push({ time: performance.now(), values: message.values });
      if (message.type === 'visualizer-unavailable') visualizerUnavailable++;
    });
  })()`);
  const response = await send(page, { type: "ai-song-play", id: songId });
  assert.equal(response?.ok, true, JSON.stringify(response));
  const initial = await until(getOffscreen, "offscreen creation");
  const getPlayback = () => evaluate(page, "chrome.storage.session.get(['playback', 'playerOutput'])");
  const first = await until(async () => {
    const { playback, playerOutput } = await getPlayback();
    assert.equal(playerOutput, "local");
    assert.ok(!playback.needsGesture, "Chrome blocked autoplay in offscreen");
    return playback.playing && playback.position > 0 ? playback : undefined;
  }, "offscreen WAV playback");
  const second = await until(async () => {
    const { playback } = await getPlayback();
    return playback.playing && playback.position > first.position ? playback : undefined;
  }, "playback position to advance");
  console.log(`${product}: 440 Hz WAV playback ${first.position.toFixed(3)} s -> ${second.position.toFixed(3)} s (local)`);
  const analysis = await until(() => evaluate(page, `(() => {
    const frames = visualizerFrames;
    if (frames.length < 3) return;
    return { frames, unavailable: visualizerUnavailable };
  })()`), "real captureStream audio analysis");
  for (const frame of analysis.frames) {
    assert.equal(frame.values.length, 164, "Analysis must contain the compact numeric frame");
    assert.ok(frame.values.every(value => Number.isInteger(value) && value >= 0 && value <= 255));
  }
  assert.ok(analysis.frames.some(frame => frame.values[1] > 0 && frame.values.slice(36).some(value => Math.abs(value - 128) > 4)),
    "The generated 440 Hz WAV must produce actual mid-band and waveform energy");
  console.log(`Real captureStream analysis: ${analysis.frames.length} validated frames, mid-band + waveform energy; playback kept advancing.`);
  await evaluate(page, "visualizerPort.disconnect()");

  const toggle = () => send(popup, { type: "player-command", cmd: "toggle" });
  assert.equal((await toggle())?.ok, true);
  const paused = await until(async () => {
    const { playback } = await getPlayback();
    return !playback.playing && playback.position > 0 ? playback : undefined;
  }, "WAV to pause");
  const idleStart = Date.now();
  await delay(33_000);
  const remaining = await getOffscreen();
  assert.equal(remaining?.documentId, initial.documentId, "offscreen was closed or recreated while idle");
  assert.equal(remaining.contextId, initial.contextId);
  const idleSeconds = (Date.now() - idleStart) / 1000;
  assert.equal((await getPlayback()).playback.position, paused.position);
  assert.equal((await toggle())?.ok, true);
  const resumed = await until(async () => {
    const { playback } = await getPlayback();
    return playback.playing && playback.position > paused.position ? playback : undefined;
  }, "playback to resume in the same offscreen document");
  assert.equal((await getOffscreen())?.documentId, initial.documentId);
  console.log(`Same offscreen document after ${idleSeconds.toFixed(1)} s paused; resumed at ${resumed.position.toFixed(3)} s.`);
} finally {
  await call("Browser.close").catch(() => browser.kill());
  await exited.catch(() => {});
  const target = await realpath(profile);
  assert.ok(target === profile && dirname(target) === profileRoot && basename(target).startsWith("tc-jukebox-chrome-"));
  await rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
