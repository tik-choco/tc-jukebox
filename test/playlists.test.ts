import { afterEach, expect, it, vi } from "vitest";
import { PLAYLIST_TOMBSTONE_TTL, playlistContainsTrack, prunePlaylistTombstones } from "../src/shared/playlists";
import { reconcilePlaylistQueue, selectQueueIndex } from "../src/background/playlist-playback";
import { playlistHarness, song } from "./playlist-fixtures";

afterEach(() => vi.restoreAllMocks());

it.each([
  { initial: [1, 2, 3, 4], removed: 0, remaining: [2, 4], next: 4, label: "a preceding track" },
  { initial: [1, 2, 3, 4, 5], removed: 2, remaining: [1, 2, 5], next: 5, label: "the next track" },
])("keeps the surviving successor after removing the current track and then $label", async ({ initial, removed, remaining, next }) => {
  const { data, handle } = playlistHarness();
  const tracks = initial.map(number => song(number));
  const { id } = await handle({ type: "playlist-create", name: "連続削除", tracks });
  const original = data.playlists;
  const playing = { queue: tracks, queueIndex: 2, source: `playlist:${id}` as const };
  await handle({ type: "playlist-remove", id, index: 2 });
  const firstRemoval = data.playlists;
  const retained = reconcilePlaylistQueue(playing, original, firstRemoval, []);
  await handle({ type: "playlist-remove", id, index: removed });
  const reconciled = reconcilePlaylistQueue(retained, firstRemoval, data.playlists, []);
  expect(reconciled.queue[reconciled.queueIndex]).toEqual(song(3));
  expect(reconciled.playlistRetained).toBe(true);
  expect(reconciled.queue[reconciled.queueIndex + 1]).toEqual(song(next));
  const advanced = selectQueueIndex(reconciled, reconciled.queueIndex + 1);
  expect(advanced.queue).toEqual(remaining.map(number => song(number)));
  expect(advanced.queue[advanced.queueIndex]).toEqual(song(next));
  expect(advanced.playlistRetained).toBeUndefined();
});

it("creates empty and populated private snapshots, preserves inputs and advances timestamps", async () => {
  vi.spyOn(Date, "now").mockReturnValue(1000);
  const { data, handle } = playlistHarness();
  const empty = await handle({ type: "playlist-create", name: "" });
  expect(data.playlists.items[empty.id]).toMatchObject({ name: "", tracks: [], visibility: "private", createdAt: 1000, updatedAt: 1000 });
  expect(empty.id).toMatch(/^[\da-f]{8}-[\da-f-]{27}$/);
  const track = song();
  const created = await handle({ type: "playlist-create", name: "  通勤  ", tracks: [track] });
  track.tags.push("changed");
  expect(data.playlists.items[created.id].tracks[0].tags).toEqual(["rock"]);
  await handle({ type: "playlist-update", id: created.id, name: "夜", description: "説明" });
  expect(data.playlists.items[created.id]).toMatchObject({ name: "夜", description: "説明", createdAt: 1000, updatedAt: 1001 });
  await handle({ type: "playlist-add", id: created.id, tracks: [song(2), song(3)] });
  expect(data.playlists.items[created.id].updatedAt).toBe(1002);
});

it("serializes concurrent additions and resolves request factories within the transaction", async () => {
  const { data, handle } = playlistHarness();
  const { id } = await handle({ type: "playlist-create", name: "" });
  const events: number[] = [];
  await Promise.all([1, 2, 3].map(index => handle(() => {
    events.push(data.playlists.items[id].tracks.length);
    return { type: "playlist-add", id, tracks: [song(index)] };
  })));
  expect(events).toEqual([0, 1, 2]);
  expect(data.playlists.items[id].tracks).toHaveLength(3);
});

it("rejects direct and provider/metadata duplicates without partially adding a batch", async () => {
  const { data, handle } = playlistHarness();
  const { id } = await handle({ type: "playlist-create", name: "", tracks: [song()] });
  await expect(handle({ type: "playlist-add", id, tracks: [song(2), song()] })).rejects.toThrow("すでに入っています");
  await expect(handle({ type: "playlist-add", id, tracks: [{ ...song(2), title: song().title }] })).rejects.toThrow("すでに入っています");
  expect(data.playlists.items[id].tracks).toHaveLength(1);
  await expect(handle({ type: "playlist-create", name: "", tracks: [song(2), song(2)] })).rejects.toThrow("すでに入っています");
});

it("recognizes transitive library alias keys after snapshots have changed metadata", async () => {
  const { data, handle } = playlistHarness();
  data.library = [song(2), song(3)].map((track, index) => ({
    track, aliasKeys: index ? [song(2).id] : [song(1).id], liked: false, disliked: false,
    shared: false, plays: 0, skips: 0, addedAt: 1,
  }));
  const { id } = await handle({ type: "playlist-create", name: "", tracks: [song()] });
  expect(playlistContainsTrack([song()], song(3), data.library)).toBe(true);
  await expect(handle({ type: "playlist-add", id, tracks: [song(3)] })).rejects.toThrow("すでに入っています");
  expect(data.playlists.items[id].tracks).toHaveLength(1);
});

it("reorders by position and removes tracks, advancing updatedAt", async () => {
  vi.spyOn(Date, "now").mockReturnValue(1000);
  const { data, handle } = playlistHarness();
  const { id } = await handle({ type: "playlist-create", name: "", tracks: [song(1), song(2), song(3)] });
  await handle({ type: "playlist-reorder", id, from: 0, to: 2 });
  expect(data.playlists.items[id].tracks.map(track => track.id)).toEqual([song(2).id, song(3).id, song(1).id]);
  await handle({ type: "playlist-reorder", id, from: 2, to: 0 });
  await handle({ type: "playlist-remove", id, index: 1 });
  expect(data.playlists.items[id].tracks.map(track => track.id)).toEqual([song(1).id, song(3).id]);
  expect(data.playlists.items[id].updatedAt).toBe(1003);
});

it("deletes with a tombstone, restores a snapshot across worker restarts and rejects stale undo", async () => {
  vi.spyOn(Date, "now").mockReturnValue(1000);
  const { data, handle } = playlistHarness();
  const { id } = await handle({ type: "playlist-create", name: "保存", tracks: [song()] });
  const playlist = structuredClone(data.playlists.items[id]);
  const result = await handle({ type: "playlist-delete", id });
  expect(data.playlists.items[id]).toBeUndefined();
  expect(data.playlists.deleted[id]).toBe(1001);
  const fresh = playlistHarness();
  fresh.data.playlists = structuredClone(data.playlists);
  await fresh.handle({ type: "playlist-restore", playlist, deletedAt: result.deletedAt! });
  expect(fresh.data.playlists.items[id]).toMatchObject({ createdAt: 1000, updatedAt: 1002, name: "保存" });
  expect(fresh.data.playlists.deleted[id]).toBeUndefined();
  await expect(fresh.handle({ type: "playlist-restore", playlist, deletedAt: result.deletedAt! })).rejects.toThrow();
  await expect(handle({ type: "playlist-restore", playlist, deletedAt: 999 })).rejects.toThrow();
  vi.mocked(Date.now).mockReturnValue(1001 + PLAYLIST_TOMBSTONE_TTL);
  await expect(handle({ type: "playlist-restore", playlist, deletedAt: 1001 })).rejects.toThrow();
});

it("prunes only expired tombstones and returns unchanged stores without allocations", async () => {
  const now = PLAYLIST_TOMBSTONE_TTL + 10;
  const store = { items: {}, deleted: { expired: 10, recent: 11 }, prunedBefore: 0 };
  const pruned = prunePlaylistTombstones(store, now);
  expect(pruned.deleted).toEqual({ recent: 11 });
  expect(pruned.prunedBefore).toBe(11);
  expect(prunePlaylistTombstones(pruned, now)).toBe(pruned);
  vi.spyOn(Date, "now").mockReturnValue(now);
  const { data, handle } = playlistHarness();
  data.playlists = store;
  await handle({ type: "playlist-create", name: "" });
  expect(data.playlists.deleted).toEqual({ recent: 11 });
  expect(data.playlists.prunedBefore).toBe(11);
});

it("saves mixes and duplicates as independent ordered snapshots", async () => {
  const { data, handle } = playlistHarness();
  data.mixes = [{ id: "dummy-mix", name: "ミックス", description: "保存元", members: ["self"], trackKeys: ["b", "a"], createdAt: 1, ai: false }];
  data.mixTracks = { "dummy-mix": { count: 20, tracks: { a: song(), b: song(2) } } };
  const saved = await handle({ type: "playlist-save-mix", mixId: "dummy-mix" });
  const duplicate = await handle({ type: "playlist-duplicate", id: saved.id });
  expect(duplicate.id).not.toBe(saved.id);
  expect(data.playlists.items[duplicate.id]).toMatchObject({ name: "ミックス のコピー", description: "保存元", tracks: [song(2), song()] });
  await handle({ type: "playlist-remove", id: saved.id, index: 0 });
  expect(data.playlists.items[duplicate.id].tracks).toHaveLength(2);
  expect(data.mixTracks["dummy-mix"].tracks.b).toEqual(song(2));
  delete data.mixTracks["dummy-mix"].tracks.b;
  await expect(handle({ type: "playlist-save-mix", mixId: "dummy-mix" })).rejects.toThrow("曲情報");
});

it("does not mutate the current store when storage fails", async () => {
  const { data, save, handle } = playlistHarness();
  const { id } = await handle({ type: "playlist-create", name: "", tracks: [song()] });
  const original = structuredClone(data.playlists);
  save.mockRejectedValueOnce(new Error("disk"));
  await expect(handle({ type: "playlist-add", id, tracks: [song(2)] })).rejects.toThrow("disk");
  expect(data.playlists).toEqual(original);
});
