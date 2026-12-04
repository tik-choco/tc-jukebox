import { localizedMessage as t } from "../shared/localized-message";
import { createVaultSnapshot, parseVaultData, protectVaultChanges } from "../shared/vault-data";
import type { VaultData } from "../shared/vault-data";
import { pruneLibraryTombstones } from "../shared/library-tombstones";
import { mixStoreViews } from "../shared/mixes";
import { assertPlaylistStoreReadable } from "../shared/storage";
import type { LocalData, LocalLibraryEntry } from "../shared/storage";
import { trackKeys } from "../core/recommender";
import type { LibraryEntry } from "../core/types";

const localLibraryFields = ["metaCheckedAt", "aiCheckedAt", "aiNameCheckedAt", "aiNameLookup", "aiTitleFallback", "aiVideoSource", "youtubeLookup", "source"] as const;

function preserveLocalLibraryFields(current: readonly LocalLibraryEntry[], incoming: LibraryEntry[]): LocalLibraryEntry[] {
  const byKey = new Map(current.map(entry => [trackKeys(entry.track)[0], entry]));
  return incoming.map(entry => {
    const existing = byKey.get(trackKeys(entry.track)[0]);
    const localFields = existing && Object.fromEntries(localLibraryFields.filter(key => Object.hasOwn(existing, key)).map(key => [key, existing[key]]));
    const sameMetadata = existing && existing.addedAt === entry.addedAt
      && existing.track.title === entry.track.title && existing.track.artist === entry.track.artist;
    return { ...localFields, ...entry, ...(sameMetadata && existing.metadataPermission
      ? { metadataPermission: existing.metadataPermission } : {}),
      ...(sameMetadata && existing.listenerTags
        ? { listenerTags: existing.listenerTags.filter(tag => entry.track.tags.includes(tag)) } : {}),
      ...(sameMetadata && existing.track.album ? { track: { ...entry.track, album: existing.track.album } } : {}) };
  });
}

export type VaultDataRequest = { target: "background"; type: "vault-snapshot" }
  | { target: "background"; type: "vault-apply"; state: unknown; revision: string };
export type VaultDataResult = { ok: true; state: VaultData; revision: string } | { ok: true };

interface VaultBridgeDeps {
  getData(): LocalData;
  save(patch: Partial<LocalData>): Promise<void>;
}

/** Snapshot revisions stay in this worker and never contain credentials. */
export function createVaultBridge({ getData, save }: VaultBridgeDeps) {
  const snapshots = new Map<string, VaultData>();

  async function handle(request: VaultDataRequest): Promise<VaultDataResult> {
    const data = getData();
    assertPlaylistStoreReadable(data, "playlists");
    if (request.type === "vault-snapshot") {
      const state = createVaultSnapshot(data);
      const revision = crypto.randomUUID();
      snapshots.set(revision, structuredClone(state));
      // The offscreen controller serializes operations. Bound abandoned snapshots.
      if (snapshots.size > 2) snapshots.delete(snapshots.keys().next().value!);
      return { ok: true, state, revision };
    }
    const base = snapshots.get(request.revision);
    if (!base) throw new Error(t("vaultErrorRefreshBeforeRestore"));
    const now = Date.now();
    const current = createVaultSnapshot(data, now);
    const merged = protectVaultChanges(base, current, parseVaultData(request.state));
    const pruned = pruneLibraryTombstones(merged.libraryDeleted, merged.libraryPrunedBefore, now);
    merged.libraryDeleted = pruned.deleted;
    merged.libraryPrunedBefore = pruned.prunedBefore;
    if (JSON.stringify(current) !== JSON.stringify(merged)) {
      await save({
        library: preserveLocalLibraryFields(data.library, merged.library), libraryDeleted: merged.libraryDeleted,
        libraryPrunedBefore: merged.libraryPrunedBefore,
        playlists: merged.playlists, mixStore: merged.mixes, ...mixStoreViews(merged.mixes),
        settings: { ...data.settings, ...merged.settings }, settingsUpdatedAt: merged.settingsUpdatedAt, aiSongs: merged.aiSongs,
      });
    }
    snapshots.delete(request.revision);
    return { ok: true };
  }

  return { handle, reset: () => snapshots.clear() };
}
