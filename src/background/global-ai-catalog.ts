import type { GlobalAiCatalogView, GlobalAiOffer } from "../shared/global-ai";

const hiddenKey = "hiddenGlobalAiSongs";
const key = ({ peer, gid }: Pick<GlobalAiOffer, "peer" | "gid">) => JSON.stringify([peer, gid]);

export function createGlobalAiCatalog() {
  let offers: GlobalAiOffer[] = [];
  const hidden = new Set<string>();
  const ports = new Set<chrome.runtime.Port>();

  function post(port: chrome.runtime.Port, message: GlobalAiCatalogView) {
    try { port.postMessage(message); } catch { ports.delete(port); }
  }
  const view = (): GlobalAiCatalogView => ({
    type: "global-ai-catalog", songs: offers.filter(offer => !hidden.has(key(offer))),
  });
  function update() {
    const message = view();
    for (const port of ports) post(port, message);
  }
  return {
    async initialize() {
      const session = await chrome.storage.session.get<{ hiddenGlobalAiSongs?: string[] }>(hiddenKey);
      for (const id of session.hiddenGlobalAiSongs ?? []) hidden.add(id);
    },
    connect(port: chrome.runtime.Port) {
      ports.add(port);
      port.onDisconnect.addListener(() => ports.delete(port));
      post(port, view());
    },
    replace(songs: GlobalAiOffer[]) {
      offers = songs;
      update();
    },
    find(peer: string, gid: string) {
      const offer = offers.find(item => item.peer === peer && item.gid === gid);
      return offer && !hidden.has(key(offer)) ? offer : undefined;
    },
    async hide(offer: GlobalAiOffer) {
      hidden.add(key(offer));
      update();
      await chrome.storage.session.set({ [hiddenKey]: [...hidden] });
    },
    async clear() {
      offers = [];
      hidden.clear();
      update();
      await chrome.storage.session.remove([hiddenKey]).catch(() => {});
    },
  };
}
