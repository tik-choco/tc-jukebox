import { describe, expect, it, vi } from "vitest";
import { createVaultBridge } from "../src/background/vault";
import { emptyFriendState } from "../src/shared/friends";
import { emptyPlaylists } from "../src/shared/playlists";
import { defaultPlayer, defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";
import { createVaultSnapshot, mergeVaultData } from "../src/shared/vault-data";
import { LIBRARY_TOMBSTONE_TTL } from "../src/shared/library-tombstones";

function fixture() {
  let data: LocalData = {
    library: [{
      track: { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "Dummy", artist: "Example", tags: [] },
      liked: false, disliked: false, shared: true, addedAt: 10, updatedAt: 10, plays: 0, skips: 0,
      source: "YouTube", metaCheckedAt: 15, aiNameLookup: { artist: "Example", title: "Dummy", failures: 1, retryAt: 25 },
      friendHidden: true, metadataPermission: "manual",
    }],
    peers: {}, recommendations: [], settings: defaultSettings, player: defaultPlayer,
    onlinePeerIds: [], network: "offline", friendState: emptyFriendState(), mixes: [], mixTracks: {}, playlists: emptyPlaylists(),
  };
  const save = vi.fn(async (patch: Partial<LocalData>) => { data = { ...data, ...patch }; });
  return { bridge: createVaultBridge({ getData: () => data, save }), save, get: () => data };
}

describe("background vault revisions", () => {
  it("blocks snapshots and restores when the ordinary playlist store could not be read", async () => {
    const { bridge, get, save } = fixture();
    const snapshot = await bridge.handle({ target: "background", type: "vault-snapshot" });
    if (!("state" in snapshot)) throw new Error("Expected snapshot");
    const error = "プレイリストの保存データを読み込めませんでした。";
    get().playlistReadErrors = { playlists: error };
    await expect(bridge.handle({ target: "background", type: "vault-snapshot" })).rejects.toThrow(error);
    await expect(bridge.handle({ target: "background", type: "vault-apply", state: snapshot.state, revision: snapshot.revision })).rejects.toThrow(error);
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps a remote restore when its local tombstone expires between snapshot and apply", async () => {
    const clock = vi.spyOn(Date, "now");
    try {
      const { bridge, get } = fixture();
      const entry = createVaultSnapshot(get()).library[0];
      get().library = [];
      get().libraryDeleted = { [entry.track.id]: 100 };
      clock.mockReturnValue(LIBRARY_TOMBSTONE_TTL + 100);
      const snapshot = await bridge.handle({ target: "background", type: "vault-snapshot" });
      if (!("state" in snapshot)) throw new Error("Expected snapshot");
      expect(snapshot.state.libraryDeleted[entry.track.id]).toBe(100);
      const remote = structuredClone(snapshot.state);
      remote.libraryDeleted = {};
      remote.library = [{ ...entry, updatedAt: 102 }];
      clock.mockReturnValue(LIBRARY_TOMBSTONE_TTL + 101);
      await bridge.handle({ target: "background", type: "vault-apply",
        state: mergeVaultData(snapshot.state, remote), revision: snapshot.revision });
      expect(get().library).toMatchObject([{ track: entry.track, updatedAt: 102 }]);
      expect(get().libraryDeleted).toEqual({});
      expect(get().libraryPrunedBefore).toBe(101);
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps local-only metadata while applying changed portable fields", async () => {
    const { bridge, get } = fixture();
    get().library[0].track.tags = ["rock", "study", "jazz"];
    get().library[0].listenerTags = ["rock", "study"];
    const snapshot = await bridge.handle({ target: "background", type: "vault-snapshot" });
    if (!("state" in snapshot)) throw new Error("Expected snapshot");
    expect(snapshot.state.library[0]).not.toHaveProperty("metadataPermission");
    expect(snapshot.state.library[0]).not.toHaveProperty("listenerTags");
    const remote = structuredClone(snapshot.state);
    remote.library[0].liked = true;
    remote.library[0].updatedAt = 30;
    remote.library[0].track.tags = ["jazz", "study", "metal"];
    delete remote.library[0].friendHidden;
    await bridge.handle({ target: "background", type: "vault-apply", state: mergeVaultData(snapshot.state, remote), revision: snapshot.revision });
    expect(get().library[0]).toMatchObject({ liked: true, updatedAt: 30, source: "YouTube", metaCheckedAt: 15,
      aiNameLookup: { artist: "Example", title: "Dummy", failures: 1, retryAt: 25 }, metadataPermission: "manual" });
    expect(get().library[0].friendHidden).toBeUndefined();
    expect(get().library[0].listenerTags).toEqual(["study"]);
  });

  it("preserves edits made after snapshot even against newer remote clocks", async () => {
    const { bridge, get } = fixture();
    const snapshot = await bridge.handle({ target: "background", type: "vault-snapshot" });
    if (!("state" in snapshot)) throw new Error("Expected snapshot");
    const remote = structuredClone(snapshot.state);
    remote.library[0].updatedAt = 1000;
    remote.library[0].plays = 100;
    get().library[0].liked = true;
    get().library[0].updatedAt = 20;
    await bridge.handle({ target: "background", type: "vault-apply", state: remote, revision: snapshot.revision });
    expect(get().library[0]).toMatchObject({ liked: true, plays: 0, updatedAt: 20 });
  });

  it("persists a restored library boundary and rejects stale tracks in later merges", async () => {
    const { bridge, get } = fixture();
    const snapshot = await bridge.handle({ target: "background", type: "vault-snapshot" });
    if (!("state" in snapshot)) throw new Error("Expected snapshot");
    const remote = { ...snapshot.state, libraryPrunedBefore: 30 };
    await bridge.handle({ target: "background", type: "vault-apply", state: remote, revision: snapshot.revision });
    expect(get().libraryPrunedBefore).toBe(30);

    const next = await bridge.handle({ target: "background", type: "vault-snapshot" });
    if (!("state" in next)) throw new Error("Expected snapshot");
    expect(next.state.libraryPrunedBefore).toBe(30);
    const offline = structuredClone(snapshot.state);
    offline.library.push({ ...offline.library[0], track: { id: "ext:abc", title: "Offline", artist: "Example", tags: [] } });
    expect(mergeVaultData(next.state, offline).library).toEqual(next.state.library);
  });

  it("skips unchanged restores and rejects stale revisions and replays", async () => {
    const { bridge, save } = fixture();
    const snapshot = await bridge.handle({ target: "background", type: "vault-snapshot" });
    if (!("state" in snapshot)) throw new Error("Expected snapshot");
    const request = { target: "background", type: "vault-apply", state: snapshot.state, revision: snapshot.revision } as const;
    await bridge.handle(request);
    await expect(bridge.handle(request)).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
    const restarted = fixture();
    const current = await restarted.bridge.handle({ target: "background", type: "vault-snapshot" });
    expect("revision" in current && current.revision).not.toBe(snapshot.revision);
    await expect(restarted.bridge.handle(request)).rejects.toThrow();
    expect(restarted.save).not.toHaveBeenCalled();
  });
});
