import type { VaultController } from "@tik-choco/mistvault";
import { RADIO_VAULT_APP, RADIO_VAULT_SCHEMA, mergeRadioStations, parseRadioVault } from "../shared/radio-vault";
import { createStoreVaultRuntime } from "./store-vault";

/** Saved radio stations (names and starting points only) in their own versioned app, like smart playlists. */
export function createRadioVaultRuntime(main: VaultController, storage: Storage,
  ensureReady: () => Promise<void>, isCurrent: () => boolean) {
  return createStoreVaultRuntime(main, storage, ensureReady, isCurrent, {
    app: RADIO_VAULT_APP, schema: RADIO_VAULT_SCHEMA, snapshotType: "radio-vault-snapshot", applyType: "radio-vault-apply",
    changedEvent: "radio-vault-data-changed", parse: parseRadioVault, merge: mergeRadioStations,
    snapshotError: "vaultErrorRadioSnapshot", restoreError: "vaultErrorRadioRestore",
  });
}
