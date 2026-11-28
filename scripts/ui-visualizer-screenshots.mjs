import assert from "node:assert/strict";
import { until } from "./ui-cdp.mjs";

// This script runs in the existing disposable, network-offline extension fixture.
function installFrames() {
  let seed = 0x4b45494a;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const values = [174, 137, 101, 0];
  for (let band = 0; band < 32; band++) {
    values.push(Math.round(45 + 150 * Math.exp(-band / 21) * (0.35 + random() * 0.65)));
  }
  for (let sample = 0; sample < 128; sample++) {
    values.push(Math.round(128 + 64 * Math.sin(sample * Math.PI / 16) + 22 * Math.sin(sample * Math.PI / 5)));
  }
  const connect = chrome.runtime.connect.bind(chrome.runtime);
  globalThis.visualizerFixtureActive = 0;
  chrome.runtime.connect = options => {
    if (options?.name !== "visualizer") return connect(options);
    globalThis.visualizerFixtureActive++;
    let closed = false;
    const listeners = new Set();
    const notify = () => listeners.forEach(listener => listener({ type: "visualizer-frame", values }));
    const timer = setInterval(notify, 40);
    return { postMessage() {}, disconnect() {
      if (closed) return;
      closed = true;
      clearInterval(timer); listeners.clear(); globalThis.visualizerFixtureActive--;
    },
      onMessage: { addListener(listener) { listeners.add(listener); queueMicrotask(notify); }, removeListener(listener) { listeners.delete(listener); } },
      onDisconnect: { addListener() {}, removeListener() {} } };
  };
  globalThis.visualizerFixtureValues = values;
}

export async function captureVisualizerFixtures({ call, run, capture, screenSize, sessionId, scheme }) {
  if (scheme !== "dark") return;
  const evaluate = expression => run(sessionId, expression);
  await evaluate(`(${installFrames})()`);
  await evaluate("document.querySelector('.dashboard-player-bar button[aria-label=\"再生中の画面を開く\"]').click()");
  await until(() => evaluate("!!document.querySelector('.now-playing')"), "visualizer Now Playing fixture");
  await evaluate("[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'ビジュアライザー').click()");
  await until(() => evaluate("!!document.querySelector('.visualizer canvas')"), "visualizer canvas");
  await until(() => evaluate("document.querySelector('.visualizer')?.dataset.audio === 'available'"), "seeded analysis accepted by the production subscriber");
  assert.equal(await evaluate("visualizerFixtureValues.length"), 164);
  const errors = [];
  await call("Runtime.enable", {}, sessionId);
  const stop = call.on("Runtime.exceptionThrown", (event, source) => {
    if (source === sessionId) errors.push(event.exceptionDetails.text);
  });
  try {
    for (const mode of ["ball", "spray", "spectrum"]) {
      await evaluate(`(() => {
        const select = document.querySelector('select[aria-label="表示モード"]');
        select.value = ${JSON.stringify(mode)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await evaluate("new Promise(resolve => setTimeout(resolve, 350))");
      const dimensions = await evaluate("(() => { const canvas = document.querySelector('.visualizer canvas'); return [canvas.width, canvas.height]; })()");
      assert.ok(dimensions[0] > 0 && dimensions[1] > 0, `${mode} canvas must have drawable dimensions`);
      assert.equal(await evaluate("document.querySelector('.visualizer canvas').dataset.renderer"), "webgl2",
        `${mode} fixture must exercise its WebGL2 rendering path`);
      await capture(sessionId, `dashboard-visualizer-${mode}`, scheme, true);
    }
    await screenSize(sessionId, 320, 900);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "Visualizer overflows at 320px");
    await evaluate("[...document.querySelectorAll('.visualizer button')].find(button => button.textContent === '映像を一時停止').click()");
    await until(() => evaluate("visualizerFixtureActive === 0"), "visualizer pause to disconnect analysis");
    await evaluate("[...document.querySelectorAll('.visualizer button')].find(button => button.textContent === '映像を一時停止').click()");
    await until(() => evaluate("visualizerFixtureActive === 1"), "visualizer resume to subscribe once");
    await screenSize(sessionId, 1280, 900);
    await call("Runtime.evaluate", {
      expression: "[...document.querySelectorAll('.visualizer button')].find(button => button.textContent === '全画面').click()",
      userGesture: true,
    }, sessionId);
    await until(() => evaluate("document.fullscreenElement === document.querySelector('.visualizer')"), "native Fullscreen API entry");
    const escape = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 };
    await call("Input.dispatchKeyEvent", { ...escape, type: "rawKeyDown" }, sessionId);
    await call("Input.dispatchKeyEvent", { ...escape, type: "keyUp" }, sessionId);
    await until(() => evaluate("document.fullscreenElement === null"), "Escape to exit native fullscreen");
    assert.deepEqual(errors, [], "Visualizer raised a runtime exception");
    console.log("Visualizer WebGL2 ball/spray/spectrum captured with seeded local numeric frames; offline profile, 320px layout, pause/resume, native fullscreen/Escape and runtime exceptions checked");
  } finally {
    stop();
    await screenSize(sessionId, 1280, 900);
    await evaluate("[...document.querySelectorAll('nav button')].find(button => button.textContent === 'ホーム').click()");
    await until(() => evaluate("!!document.querySelector('.dashboard-player-bar')"), "player bar after visualizer fixture");
  }
}
