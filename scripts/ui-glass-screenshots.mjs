import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { until } from "./ui-cdp.mjs";

// Run the actual bundled content script against local fixtures, with a local-only
// runtime stand-in. The production shadow root remains closed.
export async function captureOverlayFixtures({ call, run, capture, screenSize, extension, scheme, addResultsOnly = false }) {
  const bundle = await readFile(join(extension, "overlay.js"), "utf8");
  for (const background of addResultsOnly ? ["bright"] : ["bright", "dark", "colorful"]) {
    const { targetId } = await call("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
    await call("Page.enable", {}, sessionId);
    await call("Network.enable", {}, sessionId);
    await call("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }, sessionId);
    await screenSize(sessionId, addResultsOnly ? 560 : 960, addResultsOnly ? 500 : 720);
    const media = [{ name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: "reduce" }];
    await call("Emulation.setEmulatedMedia", { features: media }, sessionId);
    const paint = { bright: "#ffffff", dark: "#000000", colorful: "repeating-conic-gradient(#ff3172 0% 25%, #16cddd 0% 50%) 0 / 120px 120px" }[background];
    await call("Page.setDocumentContent", { frameId: (await call("Page.getFrameTree", {}, sessionId)).frameTree.frame.id,
      html: `<!doctype html><html style="color-scheme:${scheme}"><head><meta charset="utf-8"><title>Local overlay fixture</title></head><body style="margin:0;min-height:100vh;background:${paint};font:16px system-ui"><p style="margin:24px;padding:16px;background:#ffffff;color:#1c1b1e;display:inline-block">${addResultsOnly ? "YouTube の曲を追加 · オフライン表示テスト" : `ローカル表示テスト · ${background}`}</p></body></html>` }, sessionId);
    await run(sessionId, `(() => {
      const original = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function(options) {
        const root = original.call(this, options);
        if (this.hasAttribute("data-tc-jukebox-player")) globalThis.fixtureRoot = root;
        return root;
      };
      chrome.runtime = { id: "local-ui-fixture", getURL: path => path, sendMessage: async () => ({ ok: true, playlists: [] }),
        connect: () => ({ postMessage(message) {
          if (message.type === "overlay-hide") queueMicrotask(() => fixtureReceive({ type: "overlay-visibility-result", request: "overlay-hide", scope: message.scope, ok: true, changed: true }));
          if (${addResultsOnly} && message.type === "add-page") {
            const ok = globalThis.fixtureAddSucceeded === true;
            queueMicrotask(() => fixtureReceive({ type: "overlay-result",
              requestId: message.requestId, ok, ...(ok ? {} : { error: "追加できませんでした" }) }));
          }
        }, onMessage: { addListener: listener => globalThis.fixtureReceive = listener }, onDisconnect: { addListener() {} } }) };
      chrome.storage = { local: { get: async () => ({settings: {theme: "neon"}}) },
        onChanged: { addListener() {}, removeListener() {} } };
    })()`);
    await run(sessionId, bundle);
    if (addResultsOnly) {
      await captureAddResults({ run, capture, sessionId, scheme });
      await call("Target.closeTarget", { targetId });
      continue;
    }
    await run(sessionId, `fixtureReceive({ type: "state", overlayUi: { x: 120, y: 110, minimized: false }, state: {
      volume: 65, muted: false, playing: false, position: 64, duration: 240, queueIndex: 0, queueLength: 3,
      nearbyPeers: 0, onlinePeers: 0, network: "offline", needsGesture: false, overlayEnabled: true, allSitesEnabled: true,
      current: { track: { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "静かな午後", artist: "ローカルの表示用アーティスト", tags: [] }, liked: true, likedBy: 2 }
    } })`);
    assert.equal(await run(sessionId, "!!fixtureRoot.querySelector('.player') && !fixtureRoot.querySelector('.player').hidden"), true, "Real overlay did not render");
    assert.equal(await run(sessionId, "getComputedStyle(fixtureRoot.querySelector('.player')).colorScheme"), scheme);
    assert.match(await run(sessionId, "getComputedStyle(fixtureRoot.querySelector('.player')).backdropFilter"), /blur\(24px\)/);
    assert.deepEqual(await run(sessionId, `(() => {
      const logo = fixtureRoot.querySelector(".header h2 > .brand-logo--mark");
      return logo && [logo.getAttribute("role"), logo.getAttribute("aria-label"), logo.getBoundingClientRect().width];
    })()`), ["img", "TC Jukebox", 40]);
    await capture(sessionId, `overlay-${background}`, scheme);
    if (background === "colorful") {
      await call("Emulation.setEmulatedMedia", { features: [...media, { name: "prefers-reduced-transparency", value: "reduce" }] }, sessionId);
      assert.equal(await run(sessionId, "matchMedia('(prefers-reduced-transparency: reduce)').matches"), true, "Reduced transparency emulation unavailable");
      assert.equal(await run(sessionId, "getComputedStyle(fixtureRoot.querySelector('.player')).backdropFilter"), "none", "Reduced transparency must remove backdrop filtering");
      await capture(sessionId, "overlay-reduced-transparency", scheme);
      await call("Emulation.setEmulatedMedia", { features: [...media, { name: "forced-colors", value: "active" }] }, sessionId);
      assert.equal(await run(sessionId, `(() => {
        const player = fixtureRoot.querySelector(".player");
        const probe = document.createElement("span");
        probe.style.background = "Canvas";
        document.body.append(probe);
        const actual = getComputedStyle(player);
        const valid = actual.backdropFilter === "none" && actual.backgroundColor === getComputedStyle(probe).backgroundColor;
        probe.remove();
        return valid;
      })()`), true, "Forced colors must use an opaque system surface");
      await call("Emulation.setEmulatedMedia", { features: media }, sessionId);
      const header = await run(sessionId, `(() => { const rect = fixtureRoot.querySelector('.header').getBoundingClientRect(); return { x: rect.x + 60, y: rect.y + rect.height / 2 }; })()`);
      await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...header }, sessionId);
      await call("Input.dispatchMouseEvent", { type: "mousePressed", ...header, button: "left", clickCount: 1 }, sessionId);
      await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: header.x + 30, y: header.y + 30, button: "left", buttons: 1 }, sessionId);
      assert.equal(await run(sessionId, "fixtureRoot.querySelector('.player').classList.contains('dragging')"), true, "Drag interaction must remain available");
      assert.match(await run(sessionId, "getComputedStyle(fixtureRoot.querySelector('.player')).backdropFilter"), /blur\(12px\)/, "Dragging must use the lighter blur");
      await run(sessionId, "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      const frameTimes = run(sessionId, `new Promise(resolve => {
        const samples = []; let last = performance.now();
        const frame = now => { samples.push(now - last); last = now; if (samples.length === 20) resolve(samples.slice(1)); else requestAnimationFrame(frame); };
        requestAnimationFrame(frame);
      })`);
      for (let index = 1; index <= 12; index++) {
        await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: header.x + 30 + index * 3, y: header.y + 30 + index * 2, button: "left", buttons: 1 }, sessionId);
        await run(sessionId, "new Promise(resolve => requestAnimationFrame(resolve))");
      }
      const samples = await frameTimes;
      console.log(`Overlay drag ${scheme}: ${samples.length} frame intervals, max ${Math.max(...samples).toFixed(1)}ms`);
      await call("Input.dispatchMouseEvent", { type: "mouseReleased", x: header.x + 66, y: header.y + 54, button: "left", clickCount: 1 }, sessionId);
      assert.equal(await run(sessionId, "fixtureRoot.querySelector('.player').classList.contains('dragging')"), false);
      await run(sessionId, "fixtureRoot.querySelector('.header button[aria-label=\"閉じる\"]').click()");
      await capture(sessionId, "overlay-menu", scheme);
      await run(sessionId, "fixtureRoot.querySelector('.close-menu button').click()");
      assert.equal(await run(sessionId, "!fixtureRoot.querySelector('.close-toast').hidden"), true);
      await capture(sessionId, "overlay-snackbar", scheme);
    }
    await call("Target.closeTarget", { targetId });
  }
}

async function captureAddResults({ run, capture, sessionId, scheme }) {
  await until(() => run(sessionId, "typeof fixtureReceive === 'function'"), "overlay connection");
  await run(sessionId, `(() => {
    globalThis.fixtureAddSucceeded = false;
    globalThis.fixturePageState = {
      type: "state", overlayUi: { x: 118, y: 94, minimized: false }, state: {
        volume: 65, muted: false, playing: false, position: 0, duration: 0, queueIndex: 0, queueLength: 0,
        nearbyPeers: 0, onlinePeers: 0, network: "offline", needsGesture: false, overlayEnabled: true, allSitesEnabled: true,
      },
      page: { trackId: "yt:dummyVid001", site: "YouTube", title: "静かな午後", artist: "表示用アーティスト",
        playing: true, inLibrary: false, liked: false },
    };
    fixtureReceive(fixturePageState);
  })()`);
  const button = "fixtureRoot.querySelector('.page-add')";
  await until(() => run(sessionId, `${button}?.textContent === "＋ この曲を追加" &&
    !${button}.hidden && !${button}.disabled`), "add button");
  await run(sessionId, `${button}.click()`);
  await until(() => run(sessionId, `(() => {
    const error = ${button}.nextElementSibling;
    return error?.getAttribute("role") === "status" &&
      error.textContent === "追加できませんでした" && error.getClientRects().length > 0;
  })()`), "visible add error next to the button");
  assert.equal(await run(sessionId, `${button}.disabled`), false, "Failed addition must be retryable");
  await capture(sessionId, "overlay-add-failed", scheme, true);
  await run(sessionId, `globalThis.fixtureAddSucceeded = true; ${button}.click()`);
  await until(() => run(sessionId, `${button}.textContent === "✓ 追加済み" && ${button}.disabled`), "added button");
  await run(sessionId, "fixtureReceive(fixturePageState)");
  assert.equal(await run(sessionId, `${button}.textContent`), "✓ 追加済み", "Same-track state refresh must preserve the result");
  await capture(sessionId, "overlay-add-completed", scheme, true);
}
