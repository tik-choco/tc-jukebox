import type { VaultController, VaultView } from "@tik-choco/mistvault";

/** Subscribe to application writes only while the user has enabled this vault. */
export function subscribeVaultChanges(controller: VaultController, changed: () => void,
  eventType = "vault-data-changed"): () => void {
  let port: chrome.runtime.Port | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const active = () => {
    const view = controller.getView();
    return !disposed && view.mode !== "off" && view.appEnabled;
  };
  const connect = () => {
    if (port || !active()) return;
    try {
      const next = chrome.runtime.connect({ name: "vault-data" });
      port = next;
      next.onMessage.addListener(message => { if (message?.type === eventType) changed(); });
      next.onDisconnect.addListener(() => {
        if (port !== next) return;
        port = undefined;
        if (active()) retry = setTimeout(connect, 1000);
      });
      // A restarted worker may have accepted edits before this port reconnected.
      changed();
    } catch {
      if (active()) retry = setTimeout(connect, 1000);
    }
  };
  const update = (_view: VaultView) => {
    if (active()) { connect(); return; }
    clearTimeout(retry);
    const previous = port;
    port = undefined;
    previous?.disconnect();
  };
  update(controller.getView());
  const unsubscribe = controller.subscribe(update);
  return () => {
    disposed = true;
    unsubscribe();
    update(controller.getView());
  };
}
