import { expect, it } from "vitest";
import type { PlaylistRequest } from "../src/shared/messages";
import { toListenedTrack } from "../src/background/listened";
import { playlistHarness, song } from "./playlist-fixtures";

it("accepts exact name and description bounds and rejects invalid names, descriptions and tracks", async () => {
  const { data, handle } = playlistHarness();
  const { id } = await handle({ type: "playlist-create", name: "a".repeat(80) });
  await handle({ type: "playlist-update", id, description: "a".repeat(300) });
  const before = structuredClone(data.playlists);
  const invalid: unknown[] = [
    { type: "playlist-create", name: "a".repeat(81) },
    { type: "playlist-create", name: 1 },
    { type: "playlist-create", name: "", tracks: null },
    { type: "playlist-create", name: "", tracks: {} },
    { type: "playlist-create", name: "", tracks: [null] },
    { type: "playlist-update", id, description: "a".repeat(301) },
    { type: "playlist-update", id, description: [] },
    { type: "playlist-update", id },
    { type: "playlist-delete", id: "missing" },
    { type: "playlist-delete", id: "__proto__" },
    { type: "playlist-delete", id: 1 },
    { type: "playlist-add", id, tracks: [] },
    ...[
      { title: "" }, { title: 1 }, { artist: 1 }, { id: "" }, { id: "a".repeat(201) },
      { youtubeId: "bad" }, { spotifyId: "bad" }, { tags: "bad" }, { tags: [1] },
      { tags: Array(51).fill("tag") }, { durationSec: 0 }, { durationSec: Infinity },
      { durationSec: -1 }, { durationSec: "120" }, { artwork: 1 },
    ].map(patch => ({ type: "playlist-add", id, tracks: [{ ...song(), ...patch }] })),
  ];
  for (const request of invalid) await expect(handle(request as PlaylistRequest)).rejects.toThrow();
  expect(data.playlists).toEqual(before);
});

it("rejects invalid positions without changing order", async () => {
  const { data, handle } = playlistHarness();
  const { id } = await handle({ type: "playlist-create", name: "", tracks: [song()] });
  for (const index of [-1, 1, 0.5, NaN, "0", null]) {
    await expect(handle({ type: "playlist-remove", id, index } as PlaylistRequest)).rejects.toThrow("位置");
    await expect(handle({ type: "playlist-reorder", id, from: index, to: 0 } as PlaylistRequest)).rejects.toThrow("位置");
    await expect(handle({ type: "playlist-reorder", id, from: 0, to: index } as PlaylistRequest)).rejects.toThrow("位置");
  }
  expect(data.playlists.items[id].tracks).toEqual([song()]);
});

it("enforces 500 tracks atomically for creation and additions", async () => {
  const { data, handle } = playlistHarness();
  const tracks = Array.from({ length: 500 }, (_, at) => song(at + 1));
  const { id } = await handle({ type: "playlist-create", name: "", tracks });
  await expect(handle({ type: "playlist-add", id, tracks: [song(501)] })).rejects.toThrow("500");
  await expect(handle({ type: "playlist-add", id, tracks: [song()] })).rejects.toThrow("すでに入っています");
  await expect(handle({ type: "playlist-create", name: "", tracks: [...tracks, song(501)] })).rejects.toThrow("500");
  expect(data.playlists.items[id].tracks).toHaveLength(500);
  expect(Object.keys(data.playlists.items)).toHaveLength(1);
});

it("enforces 200 playlists for create, duplicate, mix save and restore", async () => {
  const { data, handle } = playlistHarness();
  const { id } = await handle({ type: "playlist-create", name: "", tracks: [song()] });
  const original = data.playlists.items[id];
  const deleted = await handle({ type: "playlist-delete", id });
  data.playlists.items = Object.fromEntries(Array.from({ length: 200 }, (_, at) => {
    const key = `dummy-playlist-${at}`;
    return [key, { ...original, id: key }];
  }));
  data.mixes = [{ id: "dummy-mix", name: "", members: [], trackKeys: [], createdAt: 1, ai: false }];
  await expect(handle({ type: "playlist-create", name: "" })).rejects.toThrow("200");
  await expect(handle({ type: "playlist-duplicate", id: "dummy-playlist-0" })).rejects.toThrow("200");
  await expect(handle({ type: "playlist-save-mix", mixId: "dummy-mix" })).rejects.toThrow("200");
  await expect(handle({ type: "playlist-restore", playlist: original, deletedAt: deleted.deletedAt! })).rejects.toThrow("200");
  await handle({ type: "playlist-delete", id: "dummy-playlist-0" });
  await handle({ type: "playlist-restore", playlist: original, deletedAt: deleted.deletedAt! });
  expect(Object.keys(data.playlists.items)).toHaveLength(200);
});

it("duplicates and restores historical snapshots when later library aliases connect their songs", async () => {
  const { data, handle } = playlistHarness();
  const { id } = await handle({ type: "playlist-create", name: "a".repeat(80), tracks: [song(), song(2)] });
  data.library = [{ track: song(2), aliasKeys: [song().id], liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 1 }];
  const copy = await handle({ type: "playlist-duplicate", id });
  expect(data.playlists.items[copy.id].name).toHaveLength(80);
  expect(data.playlists.items[copy.id].tracks).toHaveLength(2);
  const result = await handle({ type: "playlist-delete", id });
  expect(result.playlist?.tracks).toHaveLength(2);
  await handle({ type: "playlist-restore", playlist: result.playlist!, deletedAt: result.deletedAt! });
  expect(data.playlists.items[id].tracks).toHaveLength(2);
});

it("validates restored snapshots before removing their tombstone", async () => {
  const { data, handle } = playlistHarness();
  const { id } = await handle({ type: "playlist-create", name: "", tracks: [song()] });
  const result = await handle({ type: "playlist-delete", id });
  const original = result.playlist!;
  for (const patch of [{ name: 3 }, { createdAt: -1 }, { updatedAt: Infinity }, { visibility: "public" }, { tracks: null }]) {
    await expect(handle({ type: "playlist-restore", playlist: { ...original, ...patch }, deletedAt: result.deletedAt! } as PlaylistRequest)).rejects.toThrow();
    expect(data.playlists.deleted[id]).toBe(result.deletedAt);
    expect(data.playlists.items[id]).toBeUndefined();
  }
});

it("rejects provider and external snapshot IDs that disagree with their contents atomically", async () => {
  const { data, handle } = playlistHarness();
  const { id } = await handle({ type: "playlist-create", name: "", tracks: [song()] });
  const external = toListenedTrack({ title: "Dummy Track", artist: "Dummy Artist" })!;
  const spotifyId = "dummySpotifyTrack00001";
  const spotify = { ...song(), id: `sp:${spotifyId}`, title: "Dummy Spotify Track", youtubeId: undefined, spotifyId };
  const before = structuredClone(data.playlists);
  for (const track of [
    { ...song(), youtubeId: song(2).youtubeId },
    { ...song(), id: ` ${song().id} ` },
    { ...spotify, id: song().id },
    { ...song(), spotifyId, id: spotify.id },
    { ...external, id: "arbitrary" },
    { ...external, id: "ext:dummy" },
    { ...external, title: "Another Dummy Track" },
    { ...external, artist: "Another Dummy Artist" },
    { ...external, artist: "" },
  ]) {
    await expect(handle({ type: "playlist-add", id, tracks: [track] })).rejects.toThrow("識別子");
    await expect(handle({ type: "playlist-create", name: "", tracks: [track] })).rejects.toThrow("識別子");
    expect(data.playlists).toEqual(before);
  }
  await handle({ type: "playlist-add", id, tracks: [spotify, external] });
  expect(data.playlists.items[id].tracks).toEqual([song(), spotify, external]);
});

it("accepts external IDs generated from normalized metadata and prefers YouTube for dual-provider tracks", async () => {
  const { data, handle } = playlistHarness();
  const external = toListenedTrack({ title: "Dummy Track", artist: "Dummy Artist" })!;
  const normalized = { ...external, title: " DUMMY TRACK ", artist: " DUMMY ARTIST " };
  const dualProvider = { ...song(), spotifyId: "dummySpotifyTrack00001" };
  const { id } = await handle({ type: "playlist-create", name: "", tracks: [normalized, dualProvider] });
  expect(data.playlists.items[id].tracks).toEqual([
    { ...external, title: "DUMMY TRACK", artist: "DUMMY ARTIST" }, dualProvider,
  ]);
});

it("canonicalizes trusted legacy mix snapshots while preserving the original mix", async () => {
  const { data, handle } = playlistHarness();
  const external = { ...toListenedTrack({ title: "Dummy Track", artist: "Dummy Artist" })!, artist: "Enriched Dummy Artist" };
  const spotify = { ...external, id: "ext:dummy-legacy", spotifyId: "dummySpotifyTrack00001", title: "Dummy Spotify Track" };
  data.mixes = [{ id: "dummy-mix", name: "Dummy Mix", members: [], trackKeys: [external.id, spotify.id], createdAt: 1, ai: false }];
  data.mixTracks = { "dummy-mix": { count: 20, tracks: { [external.id]: external, [spotify.id]: spotify } } };
  const before = structuredClone(data.mixTracks);
  const { id } = await handle({ type: "playlist-save-mix", mixId: "dummy-mix" });
  expect(data.playlists.items[id].tracks).toEqual([toListenedTrack(external), toListenedTrack(spotify)]);
  expect(data.mixTracks).toEqual(before);
});

it("duplicates and restores a legacy playlist with canonical snapshot IDs", async () => {
  const { data, handle } = playlistHarness();
  const track = song();
  const { id } = await handle({ type: "playlist-create", name: "", tracks: [track] });
  data.playlists.items[id].tracks[0].id = "dummy-legacy";
  const copy = await handle({ type: "playlist-duplicate", id });
  expect(data.playlists.items[copy.id].tracks).toEqual([track]);
  expect(data.playlists.items[id].tracks[0].id).toBe("dummy-legacy");
  const deleted = await handle({ type: "playlist-delete", id });
  await handle({ type: "playlist-restore", playlist: deleted.playlist!, deletedAt: deleted.deletedAt! });
  expect(data.playlists.items[id].tracks).toEqual([track]);
});

