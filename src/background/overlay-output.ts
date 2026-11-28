import { createEmbedOutput } from "./embed-output";
import { isOverlayFrameSender } from "../shared/overlay-frame";

/** The selected document is the only page allowed to host the media frame. */
export function createOverlayOutput() {
  const embed = createEmbedOutput();
  const documents = new Map<number, chrome.runtime.Port>();
  const visibility = new Map<number, { visible: boolean; reportedAt: number }>();
  let tabId: number | undefined;
  let key = "";
  let frame: chrome.runtime.Port | undefined;
  let error = false;

  function rotate() { key = crypto.randomUUID(); error = false; }
  return {
    get tabId() { return tabId; },
    owner() { return tabId === undefined ? undefined : documents.get(tabId); },
    get available() { return embed.available; },
    get selected() { return tabId !== undefined && !error; },
    owns(port: chrome.runtime.Port) { return embed.owns(port); },
    state(id: number | undefined, source?: chrome.runtime.Port) {
      if (source && (id === undefined || documents.get(id) !== source)) return;
      return id === tabId && tabId !== undefined ? { key, error, ready: embed.available } : undefined;
    },
    replacesOwner(port: chrome.runtime.Port) {
      const id = port.sender?.tab?.id;
      if (id === undefined || id !== tabId) return false;
      const previous = documents.get(id);
      return previous !== undefined && previous !== port;
    },
    connected(port: chrome.runtime.Port) {
      const id = port.sender?.tab?.id;
      if (id === undefined) return;
      if (documents.get(id) !== port) visibility.delete(id);
      documents.set(id, port);
      if (id === tabId && !key) rotate();
    },
    disconnected(port: chrome.runtime.Port) {
      const id = port.sender?.tab?.id;
      if (id === undefined || documents.get(id) !== port) return false;
      documents.delete(id);
      visibility.delete(id);
      return id === tabId;
    },
    reportVisibility(port: chrome.runtime.Port, visible: boolean, observedAt = Date.now()) {
      const id = port.sender?.tab?.id;
      if (id === undefined || documents.get(id) !== port) return false;
      visibility.set(id, { visible, reportedAt: observedAt });
      return true;
    },
    hidden(id: number) { return visibility.get(id)?.visible === false; },
    visibleTarget(since: number) {
      if (tabId === undefined) return;
      const windowId = documents.get(tabId)?.sender?.tab?.windowId;
      if (windowId === undefined) return;
      return [...visibility].filter(([id, state]) => id !== tabId && state.visible && state.reportedAt >= since
        && documents.get(id)?.sender?.tab?.windowId === windowId)
        .sort((a, b) => b[1].reportedAt - a[1].reportedAt)[0]?.[0];
    },
    async select(id: number, generation: number) {
      if (id === tabId && !error) return;
      await this.stop(generation);
      tabId = id;
      rotate();
    },
    restore(id: number) { tabId = id; rotate(); },
    async attach(port: chrome.runtime.Port, generation: number) {
      if (tabId === undefined || frame || !documents.has(tabId) || error
        || port.name !== `overlay-frame:${key}` || !isOverlayFrameSender(port.sender, key, tabId)) return false;
      await embed.attach(port, generation);
      frame = port;
      return true;
    },
    stopped(port: chrome.runtime.Port, generation: number) { embed.stopped(port, generation); },
    frameDisconnected(port: chrome.runtime.Port) { embed.disconnected(port); },
    detach(port: chrome.runtime.Port) {
      if (frame !== port) return false;
      embed.detach(port);
      frame = undefined;
      return true;
    },
    async stop(generation: number) {
      await embed.stop(generation);
      if (frame) {
        const previous = frame;
        embed.detach(previous);
        frame = undefined;
        previous.disconnect();
      }
    },
    async suspend(generation: number) { await this.stop(generation); key = ""; },
    async clear(generation: number) { await this.stop(generation); tabId = undefined; key = ""; error = false; },
    async unavailable(id: number, failedKey: string, generation: number) {
      if (id !== tabId || failedKey !== key) return false;
      await this.stop(generation);
      error = true;
      return true;
    },
    load: embed.load.bind(embed),
    command: embed.command.bind(embed),
  };
}
