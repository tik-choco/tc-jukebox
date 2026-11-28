import { expect, it } from "vitest";
import { emptyPlaylists, mergePlaylists, PLAYLIST_TOMBSTONE_TTL, prunePlaylistTombstones } from "../src/shared/playlists";
import type { Playlist, PlaylistStore } from "../src/shared/playlists";
import { song } from "./playlist-fixtures";

const playlist = (id: string, updatedAt: number, name = "ダミー"): Playlist => ({
  id, name, tracks: [song()], createdAt: 1, updatedAt,
});

function store(items: Playlist[] = [], deleted: Record<string, number> = {}, prunedBefore = 0): PlaylistStore {
  return { items: Object.fromEntries(items.map(item => [item.id, item])), deleted, prunedBefore };
}

it("records an exclusive pruning boundary and preserves it through later pruning", () => {
  const original = store([], { expired: 10, recent: 11 });
  const pruned = prunePlaylistTombstones(original, PLAYLIST_TOMBSTONE_TTL + 10);
  expect(pruned).toEqual(store([], { recent: 11 }, 11));
  expect(original).toEqual(store([], { expired: 10, recent: 11 }));
  expect(prunePlaylistTombstones(pruned, PLAYLIST_TOMBSTONE_TTL + 10)).toBe(pruned);
  const later = prunePlaylistTombstones(pruned, PLAYLIST_TOMBSTONE_TTL + 20);
  expect(later).toEqual(store([], {}, 21));
  expect(prunePlaylistTombstones(later, PLAYLIST_TOMBSTONE_TTL + 5)).toBe(later);
});

it("selects the newest live snapshot and resolves equal timestamps deterministically", () => {
  const local = store([playlist("dummy-a", 5), playlist("dummy-tie", 7, "A")]);
  const remote = store([playlist("dummy-tie", 7, "Z"), playlist("dummy-a", 10), playlist("dummy-b", 8)]);
  const before = structuredClone({ local, remote });
  const merged = mergePlaylists(local, remote);
  expect(merged.items["dummy-a"].updatedAt).toBe(10);
  expect(merged.items["dummy-tie"].name).toBe("Z");
  expect(Object.keys(merged.items)).toEqual(["dummy-a", "dummy-b", "dummy-tie"]);
  expect(mergePlaylists(remote, local)).toEqual(merged);
  expect(JSON.stringify(mergePlaylists(remote, local))).toBe(JSON.stringify(merged));
  expect({ local, remote }).toEqual(before);
  expect(merged.items["dummy-a"]).not.toBe(remote.items["dummy-a"]);
});

it("prefers the newest tombstone and lets deletion win equal timestamps", () => {
  const local = store([playlist("dummy-old", 5), playlist("dummy-tie", 10)], { "dummy-deleted": 4 });
  const remote = store([], { "dummy-deleted": 8, "dummy-old": 7, "dummy-tie": 10 });
  const merged = mergePlaylists(local, remote);
  expect(merged.items).toEqual({});
  expect(merged.deleted).toEqual({ "dummy-deleted": 8, "dummy-old": 7, "dummy-tie": 10 });
  expect(mergePlaylists(remote, local)).toEqual(merged);
});

it("keeps explicit restores that are newer than deletion", () => {
  const local = store([], { "dummy-restored": 10 });
  const remote = store([playlist("dummy-restored", 11)]);
  const merged = mergePlaylists(local, remote);
  expect(merged.items["dummy-restored"]).toEqual(remote.items["dummy-restored"]);
  expect(merged.deleted).toEqual({});
  expect(mergePlaylists(merged, local)).toEqual(merged);
});

it("prevents resurrection after tombstone expiry, including the exact expired timestamp", () => {
  const local = prunePlaylistTombstones(store([], { "dummy-stale": 10 }), PLAYLIST_TOMBSTONE_TTL + 10);
  const remote = store([playlist("dummy-stale", 10), playlist("dummy-older", 9), playlist("dummy-boundary", 11)]);
  const merged = mergePlaylists(local, remote);
  expect(merged.items).toEqual({ "dummy-boundary": remote.items["dummy-boundary"] });
  expect(merged.deleted).toEqual({});
  expect(merged.prunedBefore).toBe(11);
  expect(mergePlaylists(merged, remote)).toEqual(merged);
});

it("retains known local items when the remote pruning boundary is newer", () => {
  const local = store([playlist("dummy-local", 5), playlist("dummy-known", 4)], {}, 2);
  const remote = store([playlist("dummy-known", 6)], {}, 100);
  const merged = mergePlaylists(local, remote);
  expect(merged.items).toEqual({ "dummy-known": remote.items["dummy-known"], "dummy-local": local.items["dummy-local"] });
  expect(merged.prunedBefore).toBe(100);
  expect(mergePlaylists(merged, remote)).toEqual(merged);
});

it("is idempotent for empty, live, tombstone and pruned stores", () => {
  const examples = [emptyPlaylists(), store([playlist("dummy-live", 5)]), store([], { "dummy-deleted": 8 }, 3)];
  for (const example of examples) expect(mergePlaylists(example, example)).toEqual(example);
});
