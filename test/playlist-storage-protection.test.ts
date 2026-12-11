import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyPlaylists } from "../src/shared/playlists";
import { emptySmartPlaylists } from "../src/shared/smart-playlists";
import type { SmartPlaylist, SmartPlaylistStore } from "../src/shared/smart-playlists";
import { assertPlaylistStoreReadable, readLocal, writeLocal } from "../src/shared/storage";
import { song } from "./playlist-fixtures";

function storage(values: Record<string, unknown>) {
  const set = vi.fn(async (patch: Record<string, unknown>) => { Object.assign(values, structuredClone(patch)); });
  const remove = vi.fn(async (keys: string[]) => { for (const key of keys) delete values[key]; });
  vi.stubGlobal("chrome", { storage: { local: {
    get: vi.fn(async () => structuredClone(values)), set, remove,
  } } });
  return { values, set, remove };
}

const smart = (id: string): SmartPlaylist => ({
  id, name: "dummy", createdAt: 1, updatedAt: 1, visibility: "private",
  definition: { mode: "and", rules: [{ field: "liked", value: true }], sort: "plays-desc", limit: 10 },
});

afterEach(() => vi.unstubAllGlobals());

describe("playlist storage read protection", () => {
  it("protects saved radio stations it cannot read and keeps them out of other writes", async () => {
    const original = { prunedBefore: 0, deleted: {}, items: { "dummy-station": { id: "dummy-station", name: "", seed: { kind: "taste" }, createdAt: 1, updatedAt: 1 } } };
    const saved = storage({ radioStationsV1: original });
    const first = await readLocal();
    expect(first.radioStationsV1).toEqual({ items: {}, deleted: {}, prunedBefore: 0 });
    expect(() => assertPlaylistStoreReadable(first, "radioStationsV1")).toThrow("書き込みを停止");
    await expect(writeLocal({ radioStationsV1: { items: {}, deleted: {}, prunedBefore: 0 } })).rejects.toThrow("書き込みを停止");
    await writeLocal({ network: "offline" });
    expect(saved.values.radioStationsV1).toEqual(original);
  });

  it("distinguishes a 201-item smart store from a missing store and preserves it across writes and restarts", async () => {
    const original = { ...emptySmartPlaylists(), items: Object.fromEntries(
      Array.from({ length: 201 }, (_, index) => { const item = smart(`dummy-${index}`); return [item.id, item]; }),
    ) };
    const saved = storage({ smartPlaylistsV1: original });
    const first = await readLocal();
    expect(first.smartPlaylistsV1).toEqual(emptySmartPlaylists());
    expect(() => assertPlaylistStoreReadable(first, "smartPlaylistsV1")).toThrow("書き込みを停止");
    await expect(writeLocal({ smartPlaylistsV1: emptySmartPlaylists() })).rejects.toThrow("件数");
    await expect(writeLocal({ smartPlaylistsV1: undefined })).rejects.toThrow("書き込みを停止");
    await writeLocal({ network: "offline" });
    expect(saved.values.smartPlaylistsV1).toEqual(original);
    expect((await readLocal()).playlistReadErrors).toEqual(first.playlistReadErrors);
    expect(saved.remove).not.toHaveBeenCalled();
    expect(saved.set).toHaveBeenCalledExactlyOnceWith({ network: "offline" });
  });

  it.each([null, false, { items: {}, deleted: {}, prunedBefore: 0, unknown: true }, {
    ...emptySmartPlaylists(), items: { "dummy-invalid": { ...smart("dummy-invalid"), definition: {} } },
  }])("protects malformed smart data even before readLocal is called (%j)", async original => {
    const saved = storage({ smartPlaylistsV1: original });
    await expect(writeLocal({ smartPlaylistsV1: emptySmartPlaylists(), network: "offline" })).rejects.toThrow("書き込みを停止");
    expect(saved.values.smartPlaylistsV1).toEqual(original);
    expect(saved.set).not.toHaveBeenCalled();
    expect(saved.remove).not.toHaveBeenCalled();
  });

  it("protects malformed ordinary playlists and allows unrelated smart writes", async () => {
    const original = { items: { "dummy-invalid": { tracks: null } }, deleted: {}, prunedBefore: 0 };
    const saved = storage({ playlists: original });
    const data = await readLocal();
    expect(data.playlists).toEqual(emptyPlaylists());
    expect(() => assertPlaylistStoreReadable(data, "playlists")).toThrow("書き込みを停止");
    await expect(writeLocal({ playlists: emptyPlaylists() })).rejects.toThrow("書き込みを停止");
    await expect(writeLocal({ playlists: undefined })).rejects.toThrow("書き込みを停止");
    await writeLocal({ smartPlaylistsV1: emptySmartPlaylists() });
    expect(saved.values.playlists).toEqual(original);
    expect(saved.values.smartPlaylistsV1).toEqual(emptySmartPlaylists());
  });

  it("retains legacy ordinary playlist fields and permits their next write", async () => {
    const original = { items: { "dummy-legacy": {
      id: "dummy-legacy", name: "legacy", tracks: [song()], createdAt: 1, updatedAt: 1,
    } }, deleted: {} };
    const saved = storage({ playlists: original });
    const data = await readLocal();
    expect(data.playlists).toEqual({ ...original, prunedBefore: 0 });
    expect(data.playlistReadErrors).toBeUndefined();
    expect(() => assertPlaylistStoreReadable(data, "playlists")).not.toThrow();
    await writeLocal({ playlists: data.playlists });
    expect(saved.values.playlists).toEqual(data.playlists);
  });

  it("reads ordinary stores already above the vault count cap without dropping any records", async () => {
    const items = Object.fromEntries(Array.from({ length: 201 }, (_, index) => {
      const id = `dummy-${index}`;
      return [id, { id, name: "legacy", tracks: [song()], createdAt: 1, updatedAt: 1, legacyExtra: true }];
    }));
    const original = { items, deleted: {}, prunedBefore: 0 };
    const saved = storage({ playlists: original });
    const data = await readLocal();
    expect(data.playlists).toEqual(original);
    expect(data.playlistReadErrors).toBeUndefined();
    await writeLocal({ playlists: data.playlists });
    expect(saved.values.playlists).toEqual(original);
  });

  it("preserves a playable legacy track whose ID differs from current canonicalization", async () => {
    const track = { ...song(), id: "dummy-legacy-track-id" };
    const original = { items: { "dummy-legacy": {
      id: "dummy-legacy", name: "legacy", tracks: [track], createdAt: 1, updatedAt: 1,
    } }, deleted: {}, prunedBefore: 0 };
    const saved = storage({ playlists: original });
    const data = await readLocal();
    expect(data.playlists.items["dummy-legacy"].tracks).toEqual([track]);
    expect(data.playlistReadErrors).toBeUndefined();
    await writeLocal({ playlists: data.playlists });
    expect(saved.values.playlists).toEqual(original);
  });

  it("blocks malformed ordinary track fields while preserving the original store", async () => {
    const original = { items: { "dummy-broken": {
      id: "dummy-broken", name: "broken", tracks: [{ ...song(), tags: [null] }], createdAt: 1, updatedAt: 1,
    } }, deleted: {}, prunedBefore: 0 };
    const saved = storage({ playlists: original });
    expect((await readLocal()).playlistReadErrors?.playlists).toContain("曲情報");
    await expect(writeLocal({ playlists: emptyPlaylists() })).rejects.toThrow("曲情報");
    expect(saved.values.playlists).toEqual(original);
    expect(saved.set).not.toHaveBeenCalled();
  });

  it("keeps a structurally valid legacy smart store above 2 MiB readable", async () => {
    const longRule = { field: "title" as const, value: "あ".repeat(200) };
    const items = Object.fromEntries(Array.from({ length: 180 }, (_, index) => {
      const item = smart(`dummy-${index}`);
      item.definition.rules = Array.from({ length: 20 }, () => ({ ...longRule }));
      return [item.id, item];
    }));
    const original: SmartPlaylistStore = { ...emptySmartPlaylists(), items };
    expect(new TextEncoder().encode(JSON.stringify(original)).byteLength).toBeGreaterThan(2 * 1024 * 1024);
    storage({ smartPlaylistsV1: original });
    const data = await readLocal();
    expect(data.smartPlaylistsV1).toEqual(original);
    expect(data.playlistReadErrors).toBeUndefined();
  });

  it("initializes absent stores and never persists transient read status", async () => {
    const saved = storage({});
    const data = await readLocal();
    expect(data.playlistReadErrors).toBeUndefined();
    await writeLocal({ playlists: emptyPlaylists(), smartPlaylistsV1: emptySmartPlaylists(), playlistReadErrors: { playlists: "dummy" } });
    expect(saved.values.playlists).toEqual(emptyPlaylists());
    expect(saved.values.smartPlaylistsV1).toEqual(emptySmartPlaylists());
    expect(saved.values).not.toHaveProperty("playlistReadErrors");
  });
});
