import { isVisualizerMessage } from "../shared/visualizer-protocol";

type Target = { output: "tab" | "embed" | "local"; tabId?: number; playing: boolean } | undefined;

/**
 * Transient subscribers and sources. Analysis values never enter persistent state.
 * Only the extension's own offscreen audio (on-device files and AI songs) is analysed.
 * YouTube playback (watch tab or embed) is never a source; the visualizer falls back
 * to playback-position motion for it.
 */
export function createVisualizerRouter(extensionId: string, getTarget: () => Target) {
  const base = `chrome-extension://${extensionId}/`;
  const subscribers = new Set<chrome.runtime.Port>();
  const sources = new Map<chrome.runtime.Port, { enabled: boolean; last: number }>();
  const isLocalSource = (sender: chrome.runtime.MessageSender | undefined) =>
    sender?.id === extensionId && sender.url === base + "offscreen.html" && !sender.tab;
  function matches(port: chrome.runtime.Port): boolean {
    const target = getTarget();
    return !!target && target.playing && target.output === "local" && isLocalSource(port.sender);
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
        if (!isLocalSource(port.sender)) return true;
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
