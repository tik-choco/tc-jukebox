import { afterEach, expect, it, vi } from "vitest";
import { createSmartPlaylistManager } from "../src/background/smart-playlists";
import type { SmartDefinition, SmartPlaylist, SmartPlaylistStore } from "../src/shared/smart-playlists";
import { parseSmartVault } from "../src/shared/smart-vault";
import { playlistHarness } from "./playlist-fixtures";

const limit = 2 * 1024 * 1024;
const now = 1_700_000_000_000;
const short: SmartDefinition = { mode: "and", rules: [{ field: "liked", value: true }], sort: "added-desc", limit: 10 };
const long: SmartDefinition = { ...short, rules: Array.from({ length: 20 }, () => ({ field: "title", value: "あ".repeat(200) })) };
const bytes = (state: SmartPlaylistStore) => new TextEncoder().encode(JSON.stringify(state)).byteLength;

function playlist(id: string, definition = long): SmartPlaylist {
  return { id, name: "test", definition, createdAt: now, updatedAt: now, visibility: "private" };
}

function setup(count: number, extra?: SmartPlaylist) {
  vi.spyOn(Date, "now").mockReturnValue(now);
  const { data, save } = playlistHarness();
  const rows = Array.from({ length: count }, (_, index) => playlist(`dummy-${String(index).padStart(3, "0")}`));
  if (extra) rows.push(extra);
  const store: SmartPlaylistStore = { items: Object.fromEntries(rows.map(row => [row.id, row])), deleted: {}, prunedBefore: 0 };
  data.smartPlaylistsV1 = store;
  const manager = createSmartPlaylistManager({ getData: () => data, run: task => task(), save });
  return { data, save, store, ...manager };
}

afterEach(() => vi.restoreAllMocks());

it.each(["create", "update"] as const)("rejects a local %s above the vault's UTF-8 size limit", async action => {
  const extra = playlist("dummy-edit", short);
  const { data, save, store, handle } = setup(164, extra);
  const oversized = { ...store, items: { ...store.items, [extra.id]: playlist(extra.id) } };
  expect(bytes(store)).toBeLessThanOrEqual(limit);
  expect(JSON.stringify(oversized).length).toBeLessThan(limit);
  expect(bytes(oversized)).toBeGreaterThan(limit);
  const request = action === "create"
    ? { type: "smart-playlist-create" as const, name: "test", definition: long }
    : { type: "smart-playlist-update" as const, id: extra.id, name: "test", definition: long };
  await expect(handle(request)).rejects.toThrow("スマートプレイリストのデータが大きすぎます。");
  expect(save).not.toHaveBeenCalled();
  expect(data.smartPlaylistsV1).toBe(store);

  await expect(handle({ ...request, definition: short })).resolves.toMatchObject({ ok: true });
  expect(() => parseSmartVault(data.smartPlaylistsV1)).not.toThrow();
});

it("allows successive deletes to bring an older oversized store back under the sync limit", async () => {
  const { data, store, handle } = setup(166);
  expect(bytes(store)).toBeGreaterThan(limit);
  for (const id of ["dummy-000", "dummy-001"]) {
    await expect(handle({ type: "smart-playlist-delete", id })).resolves.toMatchObject({ ok: true });
    expect(data.smartPlaylistsV1!.deleted[id]).toBe(now + 1);
  }
  expect(bytes(data.smartPlaylistsV1!)).toBeLessThanOrEqual(limit);
  expect(() => parseSmartVault(data.smartPlaylistsV1)).not.toThrow();
});
