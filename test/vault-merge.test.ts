import { expect, it } from "vitest";
import { createVaultSnapshot, mergeVaultData, protectVaultChanges } from "../src/shared/vault-data";
import { vaultEntry, vaultLocal } from "./vault-fixtures";
import { LIBRARY_TOMBSTONE_TTL, MAX_LIBRARY_TOMBSTONES, pruneLibraryTombstones } from "../src/shared/library-tombstones";
import { PLAYLIST_TOMBSTONE_TTL, prunePlaylistTombstones } from "../src/shared/playlists";
import { pruneMixTombstones } from "../src/shared/mixes";

it("merges timestamps and equal-time conflicts deterministically and idempotently", () => {
  const left = createVaultSnapshot(vaultLocal());
  const right = structuredClone(left);
  right.library[0] = { ...vaultEntry(4), liked: false };
  right.settingsUpdatedAt = 4;
  right.settings.overlayEnabled = false;
  const playlist = { id: "dummy-playlist", name: "Dummy A", tracks: [], createdAt: 1, updatedAt: 4 };
  left.playlists.items[playlist.id] = playlist;
  right.playlists.items[playlist.id] = { ...playlist, name: "Dummy B" };
  const mix = { id: "dummy-mix", name: "Dummy A", createdAt: 1, updatedAt: 4, ai: false, members: ["self"], trackKeys: [] };
  left.mixes.items[mix.id] = mix;
  right.mixes.items[mix.id] = { ...mix, name: "Dummy B" };
  const result = mergeVaultData(left, right);
  expect(result).toEqual(mergeVaultData(right, left));
  expect(mergeVaultData(result, result)).toEqual(result);
  expect(mergeVaultData(result, left)).toEqual(result);
  expect(result.library[0].liked).toBe(false);
  expect(result.settings.overlayEnabled).toBe(false);
  expect(result.playlists.items[playlist.id].name).toBe("Dummy B");
  expect(result.mixes.items[mix.id].name).toBe("Dummy B");
  result.library[0].plays = 99;
  expect(right.library[0].plays).toBe(2);
});

it("keeps equal-time tombstones, allows later restores and prevents resurrection after pruning", () => {
  const left = createVaultSnapshot(vaultLocal());
  const right = structuredClone(left);
  right.libraryDeleted[left.library[0].track.id] = 2;
  right.library = [];
  const playlist = { id: "dummy-playlist", name: "Dummy", tracks: [], createdAt: 1, updatedAt: 2 };
  left.playlists.items[playlist.id] = playlist;
  right.playlists.deleted[playlist.id] = 2;
  left.mixes.items["dummy-mix"] = { id: "dummy-mix", name: "Dummy", createdAt: 1, updatedAt: 2, ai: false, members: [], trackKeys: [] };
  right.mixes.deleted["dummy-mix"] = 2;
  const deleted = mergeVaultData(left, right);
  expect(deleted.library).toEqual([]);
  expect(deleted.playlists.items).toEqual({});
  expect(deleted.mixes.items).toEqual({});
  const restored = structuredClone(left);
  restored.library[0].updatedAt = 3;
  expect(mergeVaultData(deleted, restored).library).toHaveLength(1);
  right.playlists.deleted = {};
  right.playlists.prunedBefore = 3;
  right.mixes.deleted = {};
  right.mixes.prunedBefore = 3;
  expect(mergeVaultData(left, right).playlists.items).toEqual({});
  expect(mergeVaultData(left, right).mixes.items).toEqual({});
  expect(mergeVaultData(left, right)).toEqual(mergeVaultData(right, left));
  left.playlists.prunedBefore = 9;
  left.mixes.prunedBefore = 9;
  expect(mergeVaultData(left, left)).toEqual(left);
});

it("protects each local record edited or deleted after snapshot even against future remote timestamps", () => {
  const base = createVaultSnapshot(vaultLocal());
  base.playlists.items.dummy = { id: "dummy", name: "Original", tracks: [], createdAt: 1, updatedAt: 2 };
  base.mixes.items.dummy = { id: "dummy", name: "Original", members: [], trackKeys: [], createdAt: 1, updatedAt: 2, ai: false };
  const current = structuredClone(base);
  current.library[0] = { ...vaultEntry(3), plays: 3 };
  delete current.playlists.items.dummy;
  current.playlists.deleted.dummy = 3;
  current.mixes.items.dummy = { ...current.mixes.items.dummy, name: "Local edit", updatedAt: 3 };
  current.settings.overlayEnabled = false;
  current.settingsUpdatedAt = 3;
  const remote = structuredClone(base);
  remote.library[0] = { ...vaultEntry(999), plays: 10 };
  remote.playlists.items.dummy.updatedAt = 999;
  remote.mixes.items.dummy.updatedAt = 999;
  remote.settingsUpdatedAt = 999;
  remote.playlists.items.other = { id: "other", name: "Remote addition", tracks: [], createdAt: 1, updatedAt: 9 };
  const result = protectVaultChanges(base, current, mergeVaultData(base, remote));
  expect(result.library[0].plays).toBe(3);
  expect(result.playlists.items.dummy).toBeUndefined();
  expect(result.playlists.deleted.dummy).toBe(3);
  expect(result.playlists.items.other).toEqual(remote.playlists.items.other);
  expect(result.mixes.items.dummy.name).toBe("Local edit");
  expect(result.settings.overlayEnabled).toBe(false);
});

it("honors locally advanced pruning boundaries during apply", () => {
  const base = createVaultSnapshot(vaultLocal());
  const remote = structuredClone(base);
  remote.playlists.items.stale = { id: "stale", name: "Dummy", tracks: [], createdAt: 1, updatedAt: 2 };
  remote.mixes.items.stale = { id: "stale", name: "Dummy", members: [], trackKeys: [], ai: false, createdAt: 1, updatedAt: 2 };
  const current = structuredClone(base);
  remote.library.push({ ...vaultEntry(2), track: { ...vaultEntry().track, id: "yt:otherVideo1", youtubeId: "otherVideo1" } });
  current.libraryPrunedBefore = 3;
  current.playlists.prunedBefore = 3;
  current.mixes.prunedBefore = 3;
  const result = protectVaultChanges(base, current, mergeVaultData(base, remote));
  expect(result.library).toEqual(current.library);
  expect(result.libraryPrunedBefore).toBe(3);
  expect(result.playlists.items).toEqual({});
  expect(result.mixes.items).toEqual({});
});

it.each([101, 102])("applies playlist and mix pruning boundaries to remote restores at %i", (updatedAt) => {
  const base = createVaultSnapshot(vaultLocal());
  base.playlists.deleted = { dummy: 100 };
  base.mixes.deleted = { dummy: 100 };
  const remote = structuredClone(base);
  remote.playlists.deleted = {};
  remote.mixes.deleted = {};
  remote.playlists.items.dummy = { id: "dummy", name: "Restored", tracks: [], createdAt: 1, updatedAt };
  remote.mixes.items.dummy = { id: "dummy", name: "Restored", members: [], trackKeys: [], ai: false, createdAt: 1, updatedAt };
  const current = structuredClone(base);
  current.playlists = prunePlaylistTombstones(current.playlists, PLAYLIST_TOMBSTONE_TTL + 101);
  current.mixes = pruneMixTombstones(current.mixes, PLAYLIST_TOMBSTONE_TTL + 101);
  const result = protectVaultChanges(base, current, mergeVaultData(base, remote));
  expect(result.playlists.items.dummy).toEqual(updatedAt >= 102 ? remote.playlists.items.dummy : undefined);
  expect(result.mixes.items.dummy).toEqual(updatedAt >= 102 ? remote.mixes.items.dummy : undefined);
  expect(result.playlists.prunedBefore).toBe(102);
  expect(result.mixes.prunedBefore).toBe(102);
});

it("protects tombstone removal without a crossed boundary and edits accompanying pruning", () => {
  const base = createVaultSnapshot(vaultLocal());
  const key = base.library[0].track.id;
  base.library = [];
  base.libraryDeleted = { [key]: 100 };
  const remote = structuredClone(base);
  remote.libraryDeleted = {};
  remote.library = [vaultEntry(102)];
  const merged = mergeVaultData(base, remote);
  const current = structuredClone(base);
  current.libraryDeleted = {};
  expect(protectVaultChanges(base, current, merged).library).toEqual([]);
  current.libraryPrunedBefore = 100;
  expect(protectVaultChanges(base, current, merged).library).toEqual([]);
  current.libraryPrunedBefore = 103;
  expect(protectVaultChanges(base, current, merged).library).toEqual([]);
  current.libraryPrunedBefore = 101;
  current.library = [{ ...vaultEntry(101), plays: 7 }];
  expect(protectVaultChanges(base, current, merged).library).toEqual(current.library);
});

it.each([99, 100, 103])("keeps pruned tombstones removed while preserving remote deletions at %i", (deletedAt) => {
  const base = createVaultSnapshot(vaultLocal());
  base.library = [];
  base.libraryDeleted = { dummy: 100 };
  base.playlists.deleted = { dummy: 100 };
  base.mixes.deleted = { dummy: 100 };
  const current = structuredClone(base);
  current.libraryDeleted = {};
  current.libraryPrunedBefore = 102;
  current.playlists = prunePlaylistTombstones(current.playlists, PLAYLIST_TOMBSTONE_TTL + 101);
  current.mixes = pruneMixTombstones(current.mixes, PLAYLIST_TOMBSTONE_TTL + 101);
  const remote = structuredClone(base);
  remote.libraryDeleted.dummy = deletedAt;
  remote.playlists.deleted.dummy = deletedAt;
  remote.mixes.deleted.dummy = deletedAt;
  const result = protectVaultChanges(base, current, mergeVaultData(base, remote));
  const expected = deletedAt > 100 ? { dummy: deletedAt } : {};
  expect(result.libraryDeleted).toEqual(expected);
  expect(result.playlists.deleted).toEqual(expected);
  expect(result.mixes.deleted).toEqual(expected);
});

it("prevents stale absent library entries from returning after tombstone pruning", () => {
  const stale = createVaultSnapshot(vaultLocal());
  const pruned = structuredClone(stale);
  pruned.library = [];
  pruned.libraryPrunedBefore = 3;
  expect(mergeVaultData(pruned, stale).library).toEqual([]);
  expect(mergeVaultData(pruned, stale)).toEqual(mergeVaultData(stale, pruned));
  stale.library[0].updatedAt = 3;
  expect(mergeVaultData(pruned, stale).library).toEqual(stale.library);
  stale.libraryPrunedBefore = 9;
  expect(mergeVaultData(stale, stale).library).toEqual(stale.library);
});

it("expires library tombstones beyond 90 days and retains exact-boundary deletions", () => {
  const now = LIBRARY_TOMBSTONE_TTL + 100;
  const deleted = { expired: 99, boundary: 100, recent: 101 };
  expect(pruneLibraryTombstones(deleted, 0, now)).toEqual({
    deleted: { boundary: 100, recent: 101 }, prunedBefore: 100,
  });
  expect(pruneLibraryTombstones(deleted, 500, now).prunedBefore).toBe(500);
  expect(deleted.expired).toBe(99);
  expect(pruneLibraryTombstones(deleted, 0, 0).deleted).toBe(deleted);
});

it("bounds a merged tombstone union and rejects stale entries at the evicted timestamp", () => {
  const left = createVaultSnapshot(vaultLocal());
  const right = structuredClone(left);
  left.library = [];
  right.library = [];
  left.libraryDeleted = Object.fromEntries(Array.from({ length: MAX_LIBRARY_TOMBSTONES }, (_, index) => [`deleted-${index}`, 10]));
  right.libraryDeleted = { extra: 10 };
  const merged = mergeVaultData(left, right);
  expect(Object.keys(merged.libraryDeleted)).toHaveLength(MAX_LIBRARY_TOMBSTONES);
  expect(merged.libraryPrunedBefore).toBe(11);
  expect(merged).toEqual(mergeVaultData(right, left));
  expect(mergeVaultData(merged, merged)).toEqual(merged);
  const evicted = Object.keys(left.libraryDeleted).find(key => !Object.hasOwn(merged.libraryDeleted, key))!;
  const stale = createVaultSnapshot(vaultLocal());
  stale.library[0] = { ...vaultEntry(10), track: { ...vaultEntry().track, id: evicted, youtubeId: undefined } };
  expect(mergeVaultData(merged, stale).library).toEqual([]);
});

it("applies explicit tombstones before pruning a merged union and preserves shared old songs", () => {
  const left = createVaultSnapshot(vaultLocal());
  const right = structuredClone(left);
  right.libraryPrunedBefore = 100;
  expect(mergeVaultData(left, right).library).toEqual(left.library);
  const key = left.library[0].track.id;
  right.library = [];
  right.libraryDeleted = { [key]: 2 };
  right.libraryPrunedBefore = 0;
  left.libraryDeleted = Object.fromEntries(Array.from({ length: MAX_LIBRARY_TOMBSTONES }, (_, index) => [`deleted-${index}`, 3]));
  const merged = mergeVaultData(left, right);
  expect(merged.library).toEqual([]);
  expect(merged.libraryPrunedBefore).toBe(3);
  expect(merged.libraryDeleted[key]).toBeUndefined();
});

it("keeps the pruning boundary safe when capacity evicts the largest valid timestamp", () => {
  const stale = createVaultSnapshot(vaultLocal());
  const removed = structuredClone(stale);
  removed.library = [];
  removed.libraryDeleted = Object.fromEntries(Array.from({ length: MAX_LIBRARY_TOMBSTONES + 1 }, (_, index) =>
    [`deleted-${index}`, Number.MAX_SAFE_INTEGER]));
  const pruned = pruneLibraryTombstones(removed.libraryDeleted, 0, 0);
  expect(pruned.prunedBefore).toBe(Number.MAX_SAFE_INTEGER);
  expect(Number.isSafeInteger(pruned.prunedBefore)).toBe(true);
  removed.libraryDeleted = pruned.deleted;
  removed.libraryPrunedBefore = pruned.prunedBefore;
  stale.library[0].updatedAt = Number.MAX_SAFE_INTEGER;
  expect(mergeVaultData(removed, stale).library).toEqual([]);
});
