import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { until } from "./ui-cdp.mjs";
import { captureLyricsFixtures } from "./ui-lyrics-screenshots.mjs";
import { captureVisualizerFixtures } from "./ui-visualizer-screenshots.mjs";

const artworkUrl = "https://i.ytimg.com/vi/dummyVid001/hqdefault.jpg";
const track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "静かな午後 — ローカルのアートワーク", artist: "表示テストのアーティスト", tags: [], artwork: artworkUrl };

function pngChunk(type, bytes) {
  const name = Buffer.from(type);
  let crc = 0xffffffff;
  for (const byte of Buffer.concat([name, bytes])) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const header = Buffer.alloc(4);
  header.writeUInt32BE(bytes.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([header, name, bytes, checksum]);
}

function artworkPng(kind) {
  const size = 384;
  const rows = Buffer.alloc(size * (1 + size * 3));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const colors = kind === "bright" ? [255, 255, 255] : kind === "dark" ? [0, 0, 0]
      : [Math.round(255 * x / (size - 1)), Math.round(255 * y / (size - 1)), Math.round(255 * (1 - x / (size - 1)))];
    const start = y * (1 + size * 3) + 1 + x * 3;
    rows.set(colors, start);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header), pngChunk("IDAT", deflateSync(rows)), pngChunk("IEND", Buffer.alloc(0))]);
}

export function fixtureScript(popupData, overlay, fixtureUrl, trackLabels = {}) {
  return `(() => {
    const base = ${JSON.stringify(popupData)};
    let state = { ...base.state, playing: true, position: 64, duration: 240, volume: 65, muted: false,
      current: { track: ${JSON.stringify({ ...track, ...trackLabels, artwork: fixtureUrl })}, liked: true, likedBy: 2 }, queueIndex: 0, queueLength: 3,
      output: 'local', playbackTarget: 'panel', overlayEnabled: true, allSitesEnabled: true, needsGesture: false };
    const ports = new Set();
    const originalSend = chrome.runtime?.sendMessage?.bind(chrome.runtime);
    const originalConnect = chrome.runtime?.connect?.bind(chrome.runtime);
    const queue = [state.current.track, { id: 'yt:dummyVid002', youtubeId: 'dummyVid002', title: '表示用の次の曲', artist: '表示テストのアーティスト', tags: [] }];
    state.queueLength = queue.length;
    const send = async request => {
      switch (request.type) {
        case 'popup-state': return { ...base, state };
        case 'queue-state': return { ok: true, queue, queueIndex: 0, revision: 'fixture' };
        case 'lyrics-state': return { enabled: true };
        case 'lyrics-get': return globalThis.fixtureLyrics;
        case 'player-command': globalThis.fixtureCommand = { cmd: request.cmd, value: request.value }; return { ok: true };
        default: return originalSend ? originalSend(request) : { ok: true, playlists: [] };
      }
    };
    const connect = options => {
      if (!['popup', 'player-panel', 'overlay'].includes(options.name) && originalConnect) return originalConnect(options);
      const listeners = new Set();
      const notify = () => listeners.forEach(listener => listener({ type: 'state', state,
        queue: [state.current?.track].filter(Boolean), overlayUi: { x: 120, y: 110, minimized: false } }));
      const port = { postMessage(message) {
        if (message?.type === 'panel-command') globalThis.fixtureCommand = { cmd: message.cmd, value: message.value };
        queueMicrotask(notify);
      }, disconnect() { ports.delete(notify); },
        onMessage: { addListener(listener) { listeners.add(listener); queueMicrotask(notify); } }, onDisconnect: { addListener() {} } };
      ports.add(notify);
      return port;
    };
    if (${overlay}) {
      const originalShadow = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function(options) {
        const root = originalShadow.call(this, options);
        if (this.hasAttribute('data-tc-jukebox-player')) globalThis.fixtureRoot = root;
        return root;
      };
      chrome.runtime = { id: 'local-playback-fixture', getURL: path => path, sendMessage: send, connect,
        onMessage: { addListener() {}, removeListener() {} } };
      chrome.storage = { local: { get: async () => ({settings: {theme: "neon"}}) },
        onChanged: { addListener() {}, removeListener() {} } };
    } else {
      chrome.runtime.sendMessage = send;
      chrome.runtime.connect = connect;
      chrome.tabs.query = async () => [{ id: 5, windowId: 2, url: 'https://music.example.test/song' }];
    }
    globalThis.fixtureLyrics = { status: 'ready', lyrics: { syncedLyrics:
      '[00:03.00]ダミーの歌詞 一行目\\n[01:01.00]ダミーの歌詞 二行目\\n[02:00.00]ダミーの歌詞 三行目' } };
    globalThis.fixtureUpdate = patch => { state = { ...state, ...patch }; ports.forEach(notify => notify()); };
    globalThis.fixtureChangeTrack = id => fixtureUpdate({ current: { ...state.current, track: { ...state.current.track, id } } });
  })()`;
}

export async function capturePlaybackFixtures({ call, run, capture, screenSize, extension, origin, output, scheme, popupData }) {
  const fixtureDirectory = join(output, "artwork-fixtures");
  await mkdir(fixtureDirectory, { recursive: true });
  const bundle = await readFile(join(extension, "overlay.js"), "utf8");
  const surfaces = [["panel", "player.html", 360], ["popup", "popup.html", 360], ["overlay", null, 960], ["dashboard-player-bar", "dashboard.html", 1280]];
  for (const kind of ["bright", "dark", "colorful"]) {
    const bytes = artworkPng(kind);
    await writeFile(join(fixtureDirectory, `${kind}.png`), bytes);
    for (const [name, file, width] of surfaces) {
      const fixtureUrl = `${artworkUrl}?local-fixture=${kind}-${name}-${scheme}`;
      const { targetId } = await call("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
      let requestError;
      let artworkRequests = 0;
      const stopListening = call.on("Fetch.requestPaused", (request, sourceSession) => {
        if (sourceSession !== sessionId) return;
        artworkRequests++;
        void call("Fetch.fulfillRequest", { requestId: request.requestId, responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "image/png" }, { name: "Cache-Control", value: "public, max-age=3600" }], body: bytes.toString("base64") }, sessionId)
          .catch(error => { requestError = error; });
      });
      try {
        await call("Page.enable", {}, sessionId);
        await screenSize(sessionId, width, 900);
        const media = [{ name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: "reduce" }];
        await call("Emulation.setEmulatedMedia", { features: media }, sessionId);
        await call("Network.enable", {}, sessionId);
        await call("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }, sessionId);
        await call("Fetch.enable", { patterns: [{ urlPattern: fixtureUrl, requestStage: "Request" }] }, sessionId);
        if (file) {
          await call("Page.addScriptToEvaluateOnNewDocument", { source: fixtureScript(popupData, false, fixtureUrl) }, sessionId);
          await call("Page.navigate", { url: `${origin}/${file}` }, sessionId);
        } else {
          await run(sessionId, `document.documentElement.style.colorScheme = ${JSON.stringify(scheme)}; document.body.style.background = 'linear-gradient(120deg, #fff7fc, #6a5285)';`);
          await run(sessionId, fixtureScript(popupData, true, fixtureUrl));
          await run(sessionId, bundle);
        }
        const root = file ? "document" : "fixtureRoot";
        const imageSelector = name === "dashboard-player-bar" ? ".dashboard-player-bar .player-bar-art img" : ".artwork-lighting img";
        await until(() => run(sessionId, `typeof ${root} !== 'undefined' && !!${root}.querySelector(${JSON.stringify(imageSelector)})?.complete && ${root}.querySelector(${JSON.stringify(imageSelector)}).naturalWidth > 0`), `${name} ${kind} artwork`);
        assert.equal(requestError, undefined);
        assert.equal(await run(sessionId, `${root}.querySelector(${JSON.stringify(imageSelector)}).getAttribute('src')`), fixtureUrl, "Artwork must retain the sanitized URL");
        assert.equal(await run(sessionId, `${root}.querySelector('.playback-button--primary[aria-pressed="true"][aria-label="一時停止"]') !== null`), true, "Play button must expose the playing state and pause action");
        console.log(`Local artwork ${name} ${kind} ${scheme}: ${artworkRequests} intercepted request(s)`);
        assert.equal(artworkRequests, 1, `${name}: visible artwork and ambient layer must share one image request`);
        await capture(sessionId, `${name}-artwork-${kind}`, scheme, name === "dashboard-player-bar");
        if (kind === "colorful") {
          await call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 }, sessionId);
          assert.equal(await run(sessionId, `[...${root}.querySelectorAll('.playback-button')].filter(button => button.getClientRects().length).every(button => {
            const bounds = button.getBoundingClientRect(); return bounds.width >= 48 && bounds.height >= 48;
          })`), true, `${name}: touch playback controls must measure at least 48px`);
          await call("Emulation.setTouchEmulationEnabled", { enabled: false }, sessionId);
        }
        if (kind === "colorful" && file) {
          // Radio playback: status with its stop button, the radio name as the source, and inactive repeat "all".
          await run(sessionId, "fixtureUpdate({ radio: { seed: { kind: 'taste' }, startedAt: 1 }, sourceName: 'あなた向けラジオ', repeat: 'all' })");
          await until(() => run(sessionId, "!!document.querySelector('.radio-status:not([hidden])') && !!document.querySelector('.playback-modes .radio-inactive')"), `${name} radio status`);
          await capture(sessionId, `${name}-radio`, scheme, name === "dashboard-player-bar");
          await run(sessionId, "fixtureUpdate({ radio: undefined, sourceName: undefined, repeat: 'off' })");
          await until(() => run(sessionId, "!document.querySelector('.radio-status:not([hidden])')"), `${name} radio cleared`);
        }
        if (name === "dashboard-player-bar" && kind === "colorful") {
          for (const responsiveWidth of [960, 800, 640, 320]) {
            await screenSize(sessionId, responsiveWidth, 900);
            await run(sessionId, "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
            const layout = await run(sessionId, `(() => {
              const bar = document.querySelector('.dashboard-player-bar');
              const bounds = bar.getBoundingClientRect();
              return { fits: document.documentElement.scrollWidth <= innerWidth && bounds.left > 0 && bounds.right < innerWidth,
                padded: parseFloat(getComputedStyle(document.querySelector('.app-shell > main')).paddingBottom) >= bounds.height + 16,
                measured: parseFloat(document.querySelector('.app-shell').style.getPropertyValue('--player-bar-height')) > 0,
                compact: getComputedStyle(bar.querySelector('.player-bar-volume')).display === 'none' };
            })()`);
            assert.deepEqual(layout, { fits: true, padded: true, measured: true, compact: responsiveWidth <= 640 }, `Player bar at ${responsiveWidth}px`);
            if (responsiveWidth === 640) await capture(sessionId, "dashboard-player-bar-compact", scheme, true);
          }
          await screenSize(sessionId, width, 900);
          await captureLyricsFixtures({ run, capture, screenSize, sessionId, scheme, surface: "dashboard" });
          await captureVisualizerFixtures({ call, run, capture, screenSize, sessionId, scheme });
          await run(sessionId, "fixtureUpdate({ preview: { title: 'ローカルの AI 曲', playing: true, loading: false }, current: undefined })");
          await until(() => run(sessionId, "document.querySelector('.dashboard-player-bar')?.textContent.includes('試聴')"), "Preview label");
          await capture(sessionId, "dashboard-player-bar-preview", scheme, true);
        }
        if (kind === "colorful" && name !== "dashboard-player-bar") {
          if (name === "panel") await captureLyricsFixtures({ run, capture, screenSize, sessionId, scheme, surface: "panel" });
          for (const feature of [{ name: "prefers-reduced-transparency", value: "reduce" }, { name: "prefers-contrast", value: "more" }, { name: "forced-colors", value: "active" }]) {
            await call("Emulation.setEmulatedMedia", { features: [...media, feature] }, sessionId);
            assert.equal(await run(sessionId, `getComputedStyle(${root}.querySelector('.artwork-lighting')).display`), "none", `${name}: ${feature.name} must hide ambient artwork`);
            if (feature.name === "prefers-reduced-transparency") await capture(sessionId, `${name}-artwork-reduced-transparency`, scheme);
          }
          await call("Emulation.setEmulatedMedia", { features: media }, sessionId);
          await run(sessionId, `fixtureUpdate({ current: { track: { ...${JSON.stringify(track)}, artwork: 'https://untrusted.example.test/cover.png' }, liked: false, likedBy: 0 } })`);
          await until(() => run(sessionId, `!${root}.querySelector('.artwork-lighting img')`), `${name} rejects untrusted artwork`);
          await run(sessionId, "fixtureUpdate({ current: undefined })");
          await until(() => run(sessionId, `!${root}.querySelector('.artwork-lighting img')`), `${name} clears missing artwork`);
        }
      } catch (error) {
        console.error(`${name} fixture diagnostics`, await run(sessionId, `({ fixture: typeof fixtureUpdate,
          images: [...${file ? "document" : "fixtureRoot"}.querySelectorAll('img')].map(img => ({ src: img.src, width: img.naturalWidth, complete: img.complete })) })`).catch(() => ({})));
        throw error;
      } finally {
        stopListening();
        await call("Target.closeTarget", { targetId });
      }
    }
  }
}
