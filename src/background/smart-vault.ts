import type { LocalData } from "../shared/storage";
import { emptySmartPlaylists, parseSmartVault, protectSmartChanges } from "../shared/smart-vault";
import { pruneSmartPlaylists } from "../shared/smart-playlists";
import type { SmartPlaylistStore } from "../shared/smart-playlists";
import { createStoreVaultBridge } from "./store-vault";

export type SmartVaultRequest = { type: "smart-vault-snapshot" }
  | { type: "smart-vault-apply"; state: unknown; revision: string };
export type SmartVaultResult = { ok: true; state: SmartPlaylistStore; revision: string } | { ok: true };
export function createSmartVaultBridge(deps: { getData(): LocalData; save(patch: Partial<LocalData>): Promise<void> }) {
  const bridge = createStoreVaultBridge(deps, { key: "smartPlaylistsV1", snapshotType: "smart-vault-snapshot",
    empty: emptySmartPlaylists, parse: parseSmartVault, prune: store => pruneSmartPlaylists(store), protect: protectSmartChanges });
  return { handle: (request: SmartVaultRequest): Promise<SmartVaultResult> => bridge.handle(request), reset: bridge.reset };
}
