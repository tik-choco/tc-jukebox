import type { VaultAdapter } from "@tik-choco/mistvault";
import { mergeVaultData, parseVaultData } from "../shared/vault-data";
import type { VaultData } from "../shared/vault-data";
import { createVaultParts } from "./vault-parts";

/** Application records stay in the service worker's serialized storage queue. */
export function createVaultAdapter(isCurrent = () => true): { adapter: VaultAdapter<VaultData>; changed(): void } {
  const listeners = new Set<() => void>();
  let revision: string | undefined;
  const adapter: VaultAdapter<VaultData> = {
    app: "tc-jukebox",
    schema: "tc-jukebox/v1",
    async snapshot() {
      const response = await chrome.runtime.sendMessage({ target: "background", type: "vault-snapshot" });
      if (!response?.ok || typeof response.revision !== "string") throw new Error("バックアップ対象を取得できませんでした");
      const state = parseVaultData(response.state);
      revision = response.revision;
      return state;
    },
    parse: parseVaultData,
    merge: mergeVaultData,
    async apply(state) {
      if (!isCurrent()) throw new Error("Vault storage was cleared");
      if (revision === undefined) throw new Error("バックアップ対象のリビジョンがありません");
      const response = await chrome.runtime.sendMessage({ target: "background", type: "vault-apply", state, revision });
      if (!response?.ok) throw new Error("バックアップを適用できませんでした");
    },
    subscribe(onChange) {
      listeners.add(onChange);
      return () => { listeners.delete(onChange); };
    },
    parts: createVaultParts(undefined, undefined, isCurrent),
  };
  return { adapter, changed: () => { for (const listener of listeners) listener(); } };
}
