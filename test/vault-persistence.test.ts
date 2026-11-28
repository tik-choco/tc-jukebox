import { describe, expect, it } from "vitest";
import type { LibraryEntry } from "../src/core/types";
import { emptyFriendState } from "../src/shared/friends";
import { migrateMixStore, pruneMixTombstones } from "../src/shared/mixes";
import { emptyPlaylists, PLAYLIST_TOMBSTONE_TTL } from "../src/shared/playlists";
import { preparePersistencePatch } from "../src/shared/persistence";
import { defaultPlayer, defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";
import { createVaultSnapshot, mergeVaultData } from "../src/shared/vault-data";

const entry = (): LibraryEntry => ({
  track: { id: "dummy-track", title: "Dummy", artist: "Example", tags: [] },
  liked: false, disliked: false, shared: true, addedAt: 10, plays: 0, skips: 0,
});
const data = (): LocalData => ({
  library: [entry()], peers: {}, recommendations: [], settings: defaultSettings,
  overlayVisibilityTokens: {}, player: defaultPlayer, onlinePeerIds: [], network: "offline",
  friendState: emptyFriendState(), mixes: [], mixTracks: {}, playlists: emptyPlaylists(),
});

describe("local persistence revisions", () => {
  it("timestamps changed entries and preserves unchanged entry revisions", () => {
    const local = data();
    const stable = preparePersistencePatch(local, { library: structuredClone(local.library) }, 20);
    expect(stable.library![0].updatedAt).toBeUndefined();
    const changed = preparePersistencePatch(local, { library: [{ ...entry(), liked: true }] }, 20);
    expect(changed.library![0].updatedAt).toBe(20);
    const clockReversed = preparePersistencePatch({ ...local, library: changed.library! }, {
      library: [{ ...changed.library![0], plays: 1 }],
    }, 15);
    expect(clockReversed.library![0].updatedAt).toBe(21);
  });

  it.each([undefined, 12])("preserves revision %s across cache-only changes", updatedAt => {
    const local = data();
    local.library[0].updatedAt = updatedAt;
    const cached = preparePersistencePatch(local, { library: [{ ...local.library[0],
      metaCheckedAt: 99, aiCheckedAt: 99, aiNameCheckedAt: 99,
      aiNameLookup: { artist: "Candidate", title: "Candidate", failures: 1, retryAt: 100 },
      aiTitleFallback: true, aiVideoSource: { title: "Raw title", channel: "Channel" },
      youtubeLookup: { failures: 1, retryAt: 100 }, source: "example",
    }] }, 99);
    expect(cached.library![0].updatedAt).toBe(updatedAt);
    expect(cached.library![0].metaCheckedAt).toBe(99);
    expect(cached.library![0].youtubeLookup).toEqual({ failures: 1, retryAt: 100 });
  });

  it.each<Partial<LibraryEntry>>([
    { liked: true }, { disliked: true }, { plays: 1 }, { skips: 1 }, { shared: false },
    { friendHidden: true }, { addedAt: 11 }, { aliasKeys: ["previous-key"] }, { lastPlayedAt: 15 },
  ])("advances revisions for portable library changes %j", change => {
    const local = data();
    local.library[0].updatedAt = 12;
    const changed = preparePersistencePatch(local, { library: [{ ...local.library[0], ...change }] }, 20);
    expect(changed.library![0].updatedAt).toBe(20);
  });

  it.each([
    { id: "other-track" }, { title: "Renamed" }, { artist: "Other artist" }, { tags: ["rock"] },
    { youtubeId: "dummyVid001" }, { spotifyId: "dummySpotifyId" },
    { artwork: "https://example.com/art.png" }, { durationSec: 120 },
  ])("advances revisions for portable track metadata changes %j", change => {
    const local = data();
    local.library[0].updatedAt = 12;
    const changed = preparePersistencePatch(local, {
      library: [{ ...local.library[0], track: { ...local.library[0].track, ...change } }],
    }, 20);
    expect(changed.library![0].updatedAt).toBe(20);
  });

  it("retains a newer remote rating after a local cache refresh", () => {
    const local = data();
    local.library[0].updatedAt = 12;
    const remote = createVaultSnapshot(local);
    remote.library[0].liked = true;
    remote.library[0].updatedAt = 15;
    const cached = preparePersistencePatch(local, {
      library: [{ ...local.library[0], metaCheckedAt: 99, youtubeLookup: "not-found" }],
    }, 99);
    const merged = mergeVaultData(createVaultSnapshot({ ...local, ...cached }), remote);
    expect(merged.library[0].liked).toBe(true);
    expect(merged.library[0].updatedAt).toBe(15);
  });

  it("retains deletion tombstones and makes deliberate re-additions newer", () => {
    const local = data();
    const removed = preparePersistencePatch(local, { library: [] }, 20);
    expect(removed.libraryDeleted).toEqual({ "dummy-track": 20 });
    const restored = preparePersistencePatch({ ...local, ...removed }, { library: [entry()] }, 15);
    expect(restored.library![0].updatedAt).toBe(21);
    expect(restored.libraryDeleted).toEqual({});
  });

  it("migrates legacy mixes with playable snapshots and records rename/delete revisions", () => {
    const local = data();
    local.mixes = [{ id: "dummy-mix", name: "Example", members: ["self"], trackKeys: ["dummy-track"], createdAt: 10, ai: false }];
    local.mixTracks = { "dummy-mix": { count: 20, tracks: { "dummy-track": entry().track } } };
    local.mixStore = migrateMixStore(local.mixes, local.mixTracks);
    expect(local.mixStore.items["dummy-mix"].snapshot?.tracks["dummy-track"]).toEqual(entry().track);
    const renamed = preparePersistencePatch(local, { mixes: [{ ...local.mixes[0], name: "Renamed" }] }, 20);
    expect(renamed.mixStore!.items["dummy-mix"].updatedAt).toBe(20);
    const removed = preparePersistencePatch({ ...local, ...renamed }, { mixes: [], mixTracks: {} }, 30);
    expect(removed.mixStore).toEqual({ items: {}, deleted: { "dummy-mix": 30 }, prunedBefore: 0 });
  });

  it("increments settings revisions only for synchronized fields", () => {
    const local = data();
    expect(preparePersistencePatch(local, { settings: { ...local.settings, volume: 0.1 } }, 20).settingsUpdatedAt).toBeUndefined();
    expect(preparePersistencePatch(local, { settings: { ...local.settings, shareByDefault: false, autoImport: false } }, 20).settingsUpdatedAt).toBeUndefined();
    expect(preparePersistencePatch(local, { settings: { ...local.settings, overlayEnabled: false } }, 20).settingsUpdatedAt).toBe(20);
  });

  it("advances mix pruning boundaries beyond expired deletion timestamps", () => {
    const store = { items: {}, deleted: { "dummy-expired": 10, "dummy-current": 11 }, prunedBefore: 0 };
    expect(pruneMixTombstones(store, PLAYLIST_TOMBSTONE_TTL + 10)).toEqual({
      items: {}, deleted: { "dummy-current": 11 }, prunedBefore: 11,
    });
  });
});
