import type { VaultController } from "@tik-choco/mistvault";
import { SMART_VAULT_APP, SMART_VAULT_SCHEMA, mergeSmartPlaylists, parseSmartVault } from "../shared/smart-vault";
import { createStoreVaultRuntime } from "./store-vault";

/** A separate versioned app keeps v1 snapshots readable by older extension versions. */
export function createSmartVaultRuntime(main: VaultController, storage: Storage,
  ensureReady: () => Promise<void>, isCurrent: () => boolean) {
  return createStoreVaultRuntime(main, storage, ensureReady, isCurrent, {
    app: SMART_VAULT_APP, schema: SMART_VAULT_SCHEMA, snapshotType: "smart-vault-snapshot", applyType: "smart-vault-apply",
    changedEvent: "smart-vault-data-changed", parse: parseSmartVault, merge: mergeSmartPlaylists,
    snapshotError: "vaultErrorSmartSnapshot", restoreError: "vaultErrorSmartRestore",
  });
}
