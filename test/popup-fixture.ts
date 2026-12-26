import { vi } from "vitest";
import messages from "../public/_locales/ja/messages.json";
import type { PopupStateResult } from "../src/shared/messages";

export async function popupFixture() {
  vi.resetModules();
  const { act } = await import("preact/test-utils");
  const { render } = await import("preact");
  const container = document.createElement("div");
  container.id = "app";
  document.body.append(container);
  const data: Extract<PopupStateResult, { ok: true }> = {
    ok: true, tabHidden: false, playlists: [],
    state: { playing: false, volume: 80, muted: false, position: 0, duration: 0, queueIndex: -1, queueLength: 0, nearbyPeers: 0, onlinePeers: 0, network: "online", needsGesture: false, overlayEnabled: true },
    settings: { consent: { version: 1, decidedAt: 1, global: "share", autoImport: true, allSites: false }, overlayEnabled: true, overlayHiddenSites: [], playbackTarget: "panel", autoImport: true, shareByDefault: true, aiTaggingEnabled: true, aiConfigured: true },
  };
  let update: () => void = () => undefined;
  const storageListeners = new Set<(changes: object, area: string) => void>();
  const sendMessage = vi.fn(async (message: any) => {
    if (message.type === "popup-state") return structuredClone(data);
    if (message.type === "player-command" && message.cmd === "volume") data.state.volume = message.value;
    if (message.type === "player-command" && message.cmd === "mute") data.state.muted = !data.state.muted;
    if (message.type === "settings-update") Object.assign(data.settings, message.settings);
    if (message.type === "popup-overlay" && message.scope === "tab") data.tabHidden = !message.visible;
    if (message.type === "popup-overlay" && message.scope === "site") data.settings.overlayHiddenSites = message.visible ? [] : ["music.example.test"];
    return { ok: true };
  });
  const query = vi.fn(async () => [{ id: 5, windowId: 2, url: "https://music.example.test/song" }]);
  const open = vi.fn(async () => undefined);
  const postMessage = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal("chrome", {
    i18n: { getMessage: (key: keyof typeof messages) => messages[key]?.message },
    runtime: { sendMessage, connect: vi.fn(() => ({ postMessage, disconnect, onMessage: { addListener: (listener: typeof update) => { update = listener; } } })) },
    permissions: { request: vi.fn(async () => true) },
    tabs: { query }, sidePanel: { open },
    storage: {
      local: { get: async () => ({ settings: data.settings }) },
      onChanged: {
        addListener: (listener: (changes: object, area: string) => void) => { storageListeners.add(listener); },
        removeListener: (listener: (changes: object, area: string) => void) => { storageListeners.delete(listener); },
      },
    },
  });
  const mount = async () => {
    await act(async () => { await import("../src/popup/main"); });
    await act(async () => { await Promise.resolve(); });
  };
  const checkbox = (label: string) => {
    const row = [...container.querySelectorAll("label")].find(node => node.textContent === label);
    if (!row) throw new Error(`Toggle missing ${label}`);
    return row.querySelector<HTMLInputElement>("input")!;
  };
  const flush = async () => { await act(async () => { await Promise.resolve(); }); };
  const toggle = async (label: string) => { await act(async () => { checkbox(label).click(); }); await flush(); };
  const click = async (label: string) => {
    const node = [...container.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>("button, a")].find(button => button.textContent === label || button.getAttribute("aria-label") === label);
    if (!node) throw new Error(`Button missing ${label}`);
    await act(async () => { node.click(); });
    await flush();
  };
  return {
    container, data, act, flush, query, sendMessage, open, postMessage, checkbox, toggle, click, mount,
    notify: async () => { await act(async () => { update(); }); },
    storage: async (changes: object = { settings: { newValue: data.settings } }) => { await act(async () => { for (const listener of storageListeners) listener(changes, "local"); }); },
    cleanup: () => { render(null, container); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); },
  };
}
