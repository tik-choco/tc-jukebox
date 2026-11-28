import { createVisualizerCapture } from "../shared/visualizer-capture";
import { isVisualizerMessage } from "../shared/visualizer-protocol";

/** A separate, disposable analysis branch leaves media playback owned by its player. */
export function connectVisualizerSource(getMedia: () => HTMLMediaElement | undefined) {
  let port: chrome.runtime.Port | undefined;
  let active = false;
  let media: HTMLMediaElement | undefined;
  let capture: ReturnType<typeof createVisualizerCapture> | undefined;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let disposed = false;
  const send = (message: unknown) => { try { if (active) port?.postMessage(message); } catch { /* Reconnect below. */ } };
  function stop() {
    media?.removeEventListener("playing", retry);
    media?.removeEventListener("loadeddata", retry);
    capture?.stop(); capture = undefined; media = undefined;
  }
  function retry() {
    if (!active) return;
    capture?.stop(); capture = undefined;
    update();
  }
  function update() {
    if (!active) return;
    const current = getMedia();
    if (current === media && capture) return;
    stop();
    if (!current) { send({ type: "visualizer-unavailable" }); return; }
    media = current;
    current.addEventListener("playing", retry);
    current.addEventListener("loadeddata", retry);
    capture = createVisualizerCapture(current,
      values => send({ type: "visualizer-frame", values }),
      () => send({ type: "visualizer-unavailable" }));
    void capture.start();
  }
  function connect() {
    if (disposed) return;
    try {
      port = chrome.runtime.connect({ name: "visualizer-source" });
      port.onMessage.addListener((message: unknown) => {
        if (!isVisualizerMessage(message) || message.type !== "visualizer-control") return;
        active = message.active;
        clearInterval(timer);
        timer = undefined;
        if (active) { update(); timer = setInterval(update, 500); } else stop();
      });
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        port = undefined;
        active = false;
        clearInterval(timer);
        timer = undefined;
        stop();
        if (!disposed) reconnect = setTimeout(connect, 1000);
      });
    } catch { reconnect = setTimeout(connect, 1000); }
  }
  connect();
  return () => { disposed = true; clearTimeout(reconnect); clearInterval(timer); active = false; stop(); port?.disconnect(); };
}
