import { isVisualizerMessage } from "../shared/visualizer-protocol";

type Target = { output: "tab" | "embed" | "local"; tabId?: number; playing: boolean } | undefined;
export function isVisualizerEmbed(url: string | undefined, ancestors: ArrayLike<string>, extensionOrigin: string): boolean {
  return !!url?.startsWith("https://www.youtube-nocookie.com/embed/")
    && ancestors.length > 0 && ancestors[ancestors.length - 1] === extensionOrigin;
}

/** Transient subscribers and sources. Analysis values never enter persistent state. */
export function createVisualizerRouter(extensionId: string, getTarget: () => Target) {
  const base = `chrome-extension://${extensionId}/`;
  const subscribers = new Set<chrome.runtime.Port>();
  const sources = new Map<chrome.runtime.Port, { enabled: boolean; last: number }>();
  function matches(port: chrome.runtime.Port): boolean {
    const sender = port.sender;
    const target = getTarget();
    if (!target || !target.playing || sender?.id !== extensionId) return false;
    if (target.output === "local") return sender.url === base + "offscreen.html" && !sender.tab;
    if (target.output === "tab") return sender.frameId === 0 && sender.tab?.id === target.tabId
      && sender.url?.startsWith("https://www.youtube.com/") === true;
    // Extension side-panel frames can have no sender tab/frame ID. The content entry
    // independently checks the browser-provided top ancestor origin before connecting.
    return sender.url?.startsWith("https://www.youtube-nocookie.com/embed/") === true;
  }
  function broadcast(message: unknown) {
    for (const port of subscribers) {
      try { port.postMessage(message); } catch { subscribers.delete(port); }
    }
  }
  function sync() {
    let enabled = false;
    for (const [port, state] of sources) {
      const active = subscribers.size > 0 && matches(port);
      enabled ||= active;
      if (state.enabled === active) continue;
      state.enabled = active;
      state.last = -Infinity;
      try { port.postMessage({ type: "visualizer-control", active }); } catch { sources.delete(port); }
    }
    if (subscribers.size && !enabled) broadcast({ type: "visualizer-unavailable" });
  }
  return {
    sync,
    connect(port: chrome.runtime.Port): boolean {
      if (port.name !== "visualizer" && port.name !== "visualizer-source") return false;
      if (port.sender?.id !== extensionId) return true;
      if (port.name === "visualizer") {
        const page = port.sender.url?.split(/[?#]/, 1)[0];
        if (page !== base + "dashboard.html" && page !== base + "player.html") return true;
        subscribers.add(port);
        port.onDisconnect.addListener(() => { subscribers.delete(port); sync(); });
      } else {
        const sender = port.sender;
        const supported = (sender.url === base + "offscreen.html" && !sender.tab)
          || (sender.frameId === 0 && sender.url?.startsWith("https://www.youtube.com/"))
          || sender.url?.startsWith("https://www.youtube-nocookie.com/embed/");
        if (!supported) return true;
        const state = { enabled: false, last: -Infinity };
        sources.set(port, state);
        port.onDisconnect.addListener(() => { sources.delete(port); sync(); });
        port.onMessage.addListener((message: unknown) => {
          if (!state.enabled || !subscribers.size || !matches(port) || !isVisualizerMessage(message)) return;
          if (message.type === "visualizer-unavailable") { broadcast({ type: message.type }); return; }
          if (message.type !== "visualizer-frame") return;
          const now = performance.now();
          if (now - state.last < 1000 / 30) return;
          state.last = now;
          broadcast({ type: message.type, values: message.values });
        });
      }
      sync();
      return true;
    },
  };
}
