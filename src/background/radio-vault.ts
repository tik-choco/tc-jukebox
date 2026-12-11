import type { LocalData } from "../shared/storage";
import { emptyRadioStations, parseRadioVault, protectRadioChanges } from "../shared/radio-vault";
import { pruneRadioStations } from "../shared/radio-stations";
import type { RadioStationStore } from "../shared/radio-stations";
import { createStoreVaultBridge } from "./store-vault";

export type RadioVaultRequest = { type: "radio-vault-snapshot" }
  | { type: "radio-vault-apply"; state: unknown; revision: string };
export type RadioVaultResult = { ok: true; state: RadioStationStore; revision: string } | { ok: true };
/** Saved radio stations ride in their own vault app, like smart playlists, only while the vault is in use. */
export function createRadioVaultBridge(deps: { getData(): LocalData; save(patch: Partial<LocalData>): Promise<void> }) {
  const bridge = createStoreVaultBridge(deps, { key: "radioStationsV1", snapshotType: "radio-vault-snapshot",
    empty: emptyRadioStations, parse: parseRadioVault, prune: store => pruneRadioStations(store), protect: protectRadioChanges });
  return { handle: (request: RadioVaultRequest): Promise<RadioVaultResult> => bridge.handle(request), reset: bridge.reset };
}
