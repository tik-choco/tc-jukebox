import { localizedMessage as t } from "../shared/localized-message";
import { assertPlaylistStoreReadable } from "../shared/storage";
import type { LocalData } from "../shared/storage";
import { emptySmartPlaylists, parseSmartVault, protectSmartChanges } from "../shared/smart-vault";
import { pruneSmartPlaylists } from "../shared/smart-playlists";
import type { SmartPlaylistStore } from "../shared/smart-playlists";

export type SmartVaultRequest = { type: "smart-vault-snapshot" }
  | { type: "smart-vault-apply"; state: unknown; revision: string };
export type SmartVaultResult = { ok: true; state: SmartPlaylistStore; revision: string } | { ok: true };
export function createSmartVaultBridge(deps: { getData(): LocalData; save(patch: Partial<LocalData>): Promise<void> }) {
  const snapshots = new Map<string, SmartPlaylistStore>();
  return {
    async handle(request: SmartVaultRequest): Promise<SmartVaultResult> {
      const data = deps.getData();
      assertPlaylistStoreReadable(data, "smartPlaylistsV1");
      const current = parseSmartVault(data.smartPlaylistsV1 ?? emptySmartPlaylists());
      if (request.type === "smart-vault-snapshot") {
        const revision = crypto.randomUUID();
        snapshots.set(revision, structuredClone(current));
        if (snapshots.size > 2) snapshots.delete(snapshots.keys().next().value!);
        return { ok: true, state: current, revision };
      }
      const base = snapshots.get(request.revision);
      if (!base) throw new Error(t("vaultErrorRefresh"));
      const merged = parseSmartVault(pruneSmartPlaylists(protectSmartChanges(base, current, parseSmartVault(request.state))));
      if (JSON.stringify(current) !== JSON.stringify(merged)) await deps.save({ smartPlaylistsV1: merged });
      snapshots.delete(request.revision);
      return { ok: true };
    },
    reset() { snapshots.clear(); },
  };
}
