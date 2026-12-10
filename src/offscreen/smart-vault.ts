import { AppError } from "../shared/app-error";
import { isMessageKey } from "../shared/localized-message";
import { createVault, loadAppState, saveAppState } from "@tik-choco/mistvault";
import type { VaultAdapter, VaultController } from "@tik-choco/mistvault";
import type { SmartPlaylistStore } from "../shared/smart-playlists";
import { SMART_VAULT_APP, SMART_VAULT_SCHEMA, mergeSmartPlaylists, parseSmartVault } from "../shared/smart-vault";
import { createVaultTransport } from "./vault-transport";
import { subscribeVaultChanges } from "./vault-changes";

/** A separate versioned app keeps v1 snapshots readable by older extension versions. */
export function createSmartVaultRuntime(main: VaultController, storage: Storage,
  ensureReady: () => Promise<void>, isCurrent: () => boolean) {
  const listeners = new Set<() => void>();
  let revision: string | undefined;
  const adapter: VaultAdapter<SmartPlaylistStore> = {
    app: SMART_VAULT_APP, schema: SMART_VAULT_SCHEMA,
    async snapshot() {
      const result = await chrome.runtime.sendMessage({ target: "background", type: "smart-vault-snapshot" });
      if (!result?.ok || typeof result.revision !== "string") {
  const code = isMessageKey(result?.errorCode) ? result.errorCode
    : isMessageKey(result?.error) ? result.error : "vaultErrorSmartSnapshot";
  throw new AppError(code);
}
      revision = result.revision;
      return parseSmartVault(result.state);
    },
    parse: parseSmartVault, merge: (local, remote) => parseSmartVault(mergeSmartPlaylists(local, remote)),
    async apply(state) {
      if (!isCurrent() || !revision) throw new AppError("vaultErrorRefresh");
      const result = await chrome.runtime.sendMessage({ target: "background", type: "smart-vault-apply", state, revision });
      if (!result?.ok) {
  const code = isMessageKey(result?.errorCode) ? result.errorCode
    : isMessageKey(result?.error) ? result.error : "vaultErrorSmartRestore";
  throw new AppError(code);
}
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const saved = loadAppState(SMART_VAULT_APP, storage);
  const enabled = main.getView().appEnabled;
  if (saved.enabled !== enabled) saveAppState(SMART_VAULT_APP, { ...saved, enabled }, storage);
  const controller = createVault({ adapter, storage, transport: () => createVaultTransport(ensureReady), poll: { whenHidden: true } });
  const stopMain = main.subscribe(view => {
    if (controller.getView().appEnabled !== view.appEnabled) controller.setAppEnabled(view.appEnabled);
  });
  const stopChanges = subscribeVaultChanges(controller, () => { for (const listener of listeners) listener(); }, "smart-vault-data-changed");
  return {
    controller,
    dispose() { stopMain(); stopChanges(); controller.dispose(); },
  };
}
