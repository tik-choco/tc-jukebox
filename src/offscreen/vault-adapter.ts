import { localizedMessage as t } from "../shared/localized-message";
import type { VaultAdapter } from "@tik-choco/mistvault";
import { mergeVaultData, parseVaultData } from "../shared/vault-data";
import type { VaultData } from "../shared/vault-data";
import { createVaultParts } from "./vault-parts";

export function listAiSongParts(state: VaultData) {
  return Object.values(state.aiSongs?.items ?? {}).map(({ partId, bytes }) => ({ id: partId, size: bytes }));
}

/** Application records stay in the service worker's serialized storage queue. */
export function createVaultAdapter(isCurrent = () => true) {
  const listeners = new Set<() => void>();
  let revision: string | undefined;
  let snapshot: VaultData | undefined;
  const adapter: VaultAdapter<VaultData> = {
    app: "tc-jukebox",
    schema: "tc-jukebox/v1",
    async snapshot() {
      const response = await chrome.runtime.sendMessage({ target: "background", type: "vault-snapshot" });
      if (!response?.ok || typeof response.revision !== "string") throw new Error(t("vaultErrorSnapshot"));
      const state = parseVaultData(response.state);
      revision = response.revision;
      snapshot = state;
      return state;
    },
    parse: parseVaultData,
    merge: mergeVaultData,
    async apply(state) {
      if (!isCurrent()) throw new Error("Vault storage was cleared");
      if (revision === undefined) throw new Error(t("vaultErrorRevisionMissing"));
      const response = await chrome.runtime.sendMessage({ target: "background", type: "vault-apply", state, revision });
      if (!response?.ok) throw new Error(t("vaultErrorApply"));
    },
    subscribe(onChange) {
      listeners.add(onChange);
      return () => { listeners.delete(onChange); };
    },
    parts: createVaultParts(listAiSongParts, undefined, isCurrent),
  };
  return { adapter, latestSnapshot: () => snapshot, changed: () => { for (const listener of listeners) listener(); } };
}
