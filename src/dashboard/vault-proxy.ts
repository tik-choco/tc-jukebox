import { localizedMessage as t } from "../shared/localized-message";
import type { VaultView, VaultMode } from "@tik-choco/mistvault";

/** Offscreen commands return promises because extension messages cross contexts. */
export function createVaultProxy(runtime = chrome.runtime, openChannel = (name: string) => new BroadcastChannel(name)) {
  let view: VaultView = {
    mode: "off", appEnabled: false, room: "", autoRoom: "", hasCode: false,
    status: "off", savedAt: 0, restoredAt: 0, lastSeq: 0,
    parts: { stored: 0, pending: 0, omitted: 0 },
  };
  const subscribers = new Set<(value: VaultView) => void>();
  let disposed = false;
  const pendingSecrets = new Set<() => void>();
  const update = (next: VaultView) => {
    if (disposed) return;
    view = next;
    subscribers.forEach(callback => callback(view));
  };
  const receive = (message: unknown, sender: chrome.runtime.MessageSender) => {
    if (!message || sender.id !== runtime.id || sender.url !== runtime.getURL("offscreen.html")) return;
    const event = message as { target?: string; type?: string; view?: VaultView };
    if (event.target === "dashboard" && event.type === "vault-view" && event.view) update(event.view);
  };
  runtime.onMessage?.addListener(receive);
  async function command<T>(method: string, ...args: unknown[]): Promise<T> {
    if (disposed) throw new Error(t("vaultErrorClosed"));
    const reply = await runtime.sendMessage({ target: "offscreen", type: "vault-command", method, args });
    if (!reply?.ok) throw new Error(reply?.error || t("vaultErrorConnection"));
    return reply.value as T;
  }
  const refresh = async () => { const next = await command<VaultView>("getView"); if (next) update(next); };
  async function mutate<T>(method: string, ...args: unknown[]): Promise<T> {
    const value = await command<T>(method, ...args);
    await refresh();
    return value;
  }
  function secret<T>(method: "importCode" | "revealCode", args: unknown[] = []): Promise<T> {
    if (disposed) return Promise.reject(new Error(t("vaultErrorClosed")));
    return new Promise((resolve, reject) => {
      const channel = openChannel("tc-jukebox-vault-secret");
      const id = crypto.randomUUID();
      const finish = () => { clearTimeout(timeout); channel.close(); pendingSecrets.delete(cancel); };
      const cancel = () => { finish(); reject(new Error(t("vaultErrorCodeTimeout"))); };
      const timeout = setTimeout(cancel, 15_000);
      pendingSecrets.add(cancel);
      channel.onmessage = event => {
        const reply = event.data;
        if (reply?.id !== id || typeof reply.ok !== "boolean") return;
        finish();
        if (reply.ok) resolve(reply.value as T);
        else reject(new Error(t("vaultErrorCodeFailed")));
      };
      channel.postMessage({ id, method, args });
    });
  }
  return {
    getView: () => view,
    subscribe(callback: (next: VaultView) => void) {
      subscribers.add(callback);
      return () => { subscribers.delete(callback); };
    },
    refresh,
    enable: () => mutate<void>("enable"),
    disable: () => mutate<void>("disable"),
    setAppEnabled: (on: boolean) => mutate<void>("setAppEnabled", on),
    configure: (mode: VaultMode, room?: string) => room === undefined
      ? mutate<boolean>("configure", mode) : mutate<boolean>("configure", mode, room),
    importCode: async (code: string) => { const accepted = await secret<boolean>("importCode", [code]); await refresh(); return accepted; },
    revealCode: () => secret<string | null>("revealCode"),
    saveNow: () => mutate<void>("saveNow"),
    restoreNow: () => mutate<void>("restoreNow"),
    dispose() {
      disposed = true;
      pendingSecrets.forEach(cancel => cancel());
      subscribers.clear();
      runtime.onMessage?.removeListener(receive);
    },
  };
}

export type VaultProxy = ReturnType<typeof createVaultProxy>;
