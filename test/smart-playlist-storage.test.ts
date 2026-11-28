import { afterEach, describe, expect, it, vi } from "vitest";
import { createSmartPlaylistManager } from "../src/background/smart-playlists";
import { createSmartVaultBridge } from "../src/background/smart-vault";
import { buildQueue } from "../src/background/player";
import { createVaultSnapshot, parseVaultData } from "../src/shared/vault-data";
import { emptySmartPlaylists, mergeSmartPlaylists, pruneSmartPlaylists } from "../src/shared/smart-playlists";
import type { SmartDefinition, SmartPlaylist, SmartPlaylistStore } from "../src/shared/smart-playlists";
import { parseSmartVault, protectSmartChanges } from "../src/shared/smart-vault";
import { PLAYLIST_TOMBSTONE_TTL } from "../src/shared/playlists";
import { playlistHarness, song } from "./playlist-fixtures";
import type { LocalData } from "../src/shared/storage";

const definition: SmartDefinition = { mode: "and", rules: [{ field: "liked", value: true }], sort: "plays-desc", limit: 10 };
function harness() {
  const { data } = playlistHarness();
  const save = vi.fn(async (patch: Partial<LocalData>) => { Object.assign(data, structuredClone(patch)); });
  const manager = createSmartPlaylistManager({ getData: () => data, save, run: task => task() });
  return { data, save, ...manager };
}
const item = (updatedAt = 1): SmartPlaylist => ({ id: "dummy-smart", name: "test", definition, createdAt: 1, updatedAt, visibility: "private" });
const store = (playlist = item()): SmartPlaylistStore => ({ ...emptySmartPlaylists(), items: { [playlist.id]: playlist } });
afterEach(() => vi.useRealTimers());

describe("smart playlist persistence", () => {
  it("creates and edits only conditions and leaves ordinary playlists intact", async () => {
    const app = harness();
    const original = structuredClone(app.data.playlists);
    const result = await app.handle({ type: "smart-playlist-create", name: " Test ", definition });
    const first = app.data.smartPlaylistsV1!.items[result.id];
    expect(first.name).toBe("Test");
    expect(first.visibility).toBe("private");
    expect(first).not.toHaveProperty("tracks");
    await app.handle({ type: "smart-playlist-update", id: result.id, name: "Edited", definition: { ...definition, limit: 2 } });
    expect(app.data.smartPlaylistsV1!.items[result.id].updatedAt).toBeGreaterThan(first.updatedAt);
    expect(app.data.playlists).toEqual(original);
    await expect(app.handle({ type: "smart-playlist-create", name: "bad", definition: { ...definition, limit: 501 } })).rejects.toThrow();
    expect(Object.keys(app.data.smartPlaylistsV1!.items)).toHaveLength(1);
  });
  it("records a tombstone and restores a validated snapshot with a later timestamp", async () => {
    const app = harness();
    const result = await app.handle({ type: "smart-playlist-create", name: "test", definition });
    const removed = await app.handle({ type: "smart-playlist-delete", id: result.id });
    expect(app.data.smartPlaylistsV1!.items[result.id]).toBeUndefined();
    expect(app.data.smartPlaylistsV1!.deleted[result.id]).toBe(removed.deletedAt);
    await expect(app.handle({ type: "smart-playlist-restore", playlist: removed.smartPlaylist!, deletedAt: removed.deletedAt! + 1 })).rejects.toThrow();
    await app.handle({ type: "smart-playlist-restore", playlist: removed.smartPlaylist!, deletedAt: removed.deletedAt! });
    expect(app.data.smartPlaylistsV1!.items[result.id].updatedAt).toBeGreaterThan(removed.deletedAt!);
    expect(app.data.smartPlaylistsV1!.deleted[result.id]).toBeUndefined();
    await expect(app.handle({ type: "smart-playlist-restore", playlist: removed.smartPlaylist!, deletedAt: removed.deletedAt! })).rejects.toThrow();
  });
  it("rejects a restore after the ordinary tombstone TTL", async () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    const app = harness();
    const created = await app.handle({ type: "smart-playlist-create", name: "test", definition });
    const removed = await app.handle({ type: "smart-playlist-delete", id: created.id });
    vi.setSystemTime(removed.deletedAt! + PLAYLIST_TOMBSTONE_TTL);
    await expect(app.handle({ type: "smart-playlist-restore", playlist: removed.smartPlaylist!, deletedAt: removed.deletedAt! })).rejects.toThrow();
  });
  it("evaluates current library entries when playback starts", () => {
    const app = harness(); app.data.smartPlaylistsV1 = store();
    app.data.library = [1, 2].map(id => ({ track: song(id), liked: id === 1, disliked: false, shared: false, plays: id, skips: 0, addedAt: 1 }));
    expect(buildQueue("smart-playlist:dummy-smart", app.data.library, [], app.data).map(track => track.id)).toEqual([song(1).id]);
    app.data.library[1].liked = true;
    expect(buildQueue("smart-playlist:dummy-smart", app.data.library, [], app.data).map(track => track.id)).toEqual([song(2).id, song(1).id]);
  });
});
describe("versioned smart vault data", () => {
  it("merges edits, deletion ties, restores, and expiry boundaries", () => {
    const first = store(item(2)); const updated = store(item(3));
    expect(mergeSmartPlaylists(first, updated)).toEqual(updated);
    const deleted = { ...emptySmartPlaylists(), deleted: { "dummy-smart": 3 } };
    expect(mergeSmartPlaylists(updated, deleted)).toEqual(deleted);
    expect(mergeSmartPlaylists(deleted, store(item(4)))).toEqual(store(item(4)));
    const expired = pruneSmartPlaylists(deleted, 3 + PLAYLIST_TOMBSTONE_TTL);
    expect(expired.deleted).toEqual({});
    expect(expired.prunedBefore).toBe(4);
    expect(mergeSmartPlaylists(expired, first).items).toEqual({});
    expect(mergeSmartPlaylists(first, expired).items).toEqual({});
  });
  it("has deterministic tie resolution without mutating input", () => {
    const left = store(item(2)); const right = store({ ...item(2), name: "another" });
    expect(mergeSmartPlaylists(left, right)).toEqual(mergeSmartPlaylists(right, left));
    expect(left.items["dummy-smart"].name).toBe("test");
    expect(left.items["dummy-smart"]).not.toHaveProperty("tracks");
  });
  it("preserves local edits made after snapshot despite remote clocks", () => {
    const base = store(item(2)); const current = store({ ...item(3), name: "local edit" });
    const remote = store({ ...item(100), name: "remote edit" });
    expect(protectSmartChanges(base, current, remote).items["dummy-smart"].name).toBe("local edit");
  });
  it("retains a remote restore when a local tombstone expires during synchronization", () => {
    const base = { ...emptySmartPlaylists(), deleted: { "dummy-smart": 2 } };
    const current = { ...emptySmartPlaylists(), prunedBefore: 3 };
    expect(protectSmartChanges(base, current, store(item(4)))).toEqual({ ...store(item(4)), prunedBefore: 3 });
  });
  it("round trips an auxiliary vault without adding fields to legacy v1 snapshots", () => {
    const app = harness();
    const legacy = createVaultSnapshot(app.data);
    app.data.smartPlaylistsV1 = store();
    expect(createVaultSnapshot(app.data)).toEqual(legacy);
    expect(parseVaultData(legacy)).toEqual(legacy);
    expect(parseSmartVault(store())).toEqual(store());
    expect(() => parseSmartVault({ ...store(), extra: true })).toThrow();
  });
  it("applies a validated synchronized snapshot with concurrent edit protection", async () => {
    const app = harness(); app.data.smartPlaylistsV1 = store(item(2));
    const bridge = createSmartVaultBridge({ getData: () => app.data, save: app.save });
    const snapshot = await bridge.handle({ type: "smart-vault-snapshot" });
    if (!("revision" in snapshot)) throw new Error("missing snapshot");
    app.data.smartPlaylistsV1 = store({ ...item(3), name: "local" });
    await bridge.handle({ type: "smart-vault-apply", revision: snapshot.revision, state: store({ ...item(100), name: "remote" }) });
    expect(app.data.smartPlaylistsV1.items["dummy-smart"].name).toBe("local");
    await expect(bridge.handle({ type: "smart-vault-apply", revision: snapshot.revision, state: store() })).rejects.toThrow();
  });
});
