import { expect, it, vi } from "vitest";
import { createSmartVaultBridge } from "../src/background/smart-vault";
import { emptySmartPlaylists } from "../src/shared/smart-playlists";
import type { SmartPlaylist, SmartPlaylistStore } from "../src/shared/smart-playlists";
import type { LocalData } from "../src/shared/storage";
import { parseSmartVault } from "../src/shared/smart-vault";
import { vaultLocal } from "./vault-fixtures";

function item(id: string, large = false): SmartPlaylist {
  return { id, name: "dummy", visibility: "private", createdAt: 1, updatedAt: 1,
    definition: { mode: "and", sort: "added-desc", limit: 10,
      rules: large ? Array.from({ length: 20 }, () => ({ field: "title", value: "曲".repeat(200) }))
        : [{ field: "liked", value: true }] } };
}
function store(count: number, prefix: string, large = false): SmartPlaylistStore {
  return { ...emptySmartPlaylists(), items: Object.fromEntries(Array.from({ length: count }, (_, index) => {
    const playlist = item(`dummy-${prefix}-${index}`, large);
    return [playlist.id, playlist];
  })) };
}
async function fixture() {
  const data = vaultLocal();
  data.smartPlaylistsV1 = emptySmartPlaylists();
  const save = vi.fn(async (patch: Partial<LocalData>) => { Object.assign(data, structuredClone(patch)); });
  const bridge = createSmartVaultBridge({ getData: () => data, save });
  const snapshot = await bridge.handle({ type: "smart-vault-snapshot" });
  if (!("revision" in snapshot)) throw new Error("missing revision");
  return { data, save, bridge, revision: snapshot.revision };
}

it("rejects 201 playlists after protecting a local addition and preserves the local state and retry snapshot", async () => {
  const app = await fixture();
  app.data.smartPlaylistsV1 = store(1, "local");
  const before = structuredClone(app.data.smartPlaylistsV1);
  const remote = store(200, "remote");
  expect(() => parseSmartVault(remote)).not.toThrow();
  await expect(app.bridge.handle({ type: "smart-vault-apply", state: remote, revision: app.revision })).rejects.toThrow("件数");
  expect(app.save).not.toHaveBeenCalled();
  expect(app.data.smartPlaylistsV1).toEqual(before);
  await app.bridge.handle({ type: "smart-vault-apply", state: store(199, "remote"), revision: app.revision });
  expect(Object.keys(app.data.smartPlaylistsV1.items)).toHaveLength(200);
});

it("rejects a protected UTF-8 payload above 2 MiB even when both inputs and the final item count fit", async () => {
  const app = await fixture();
  app.data.smartPlaylistsV1 = store(40, "local", true);
  const before = structuredClone(app.data.smartPlaylistsV1);
  const remote = store(160, "remote", true);
  expect(() => parseSmartVault(before)).not.toThrow();
  expect(() => parseSmartVault(remote)).not.toThrow();
  await expect(app.bridge.handle({ type: "smart-vault-apply", state: remote, revision: app.revision })).rejects.toThrow("大きすぎ");
  expect(app.save).not.toHaveBeenCalled();
  expect(app.data.smartPlaylistsV1).toEqual(before);
});

it("rejects malformed remote conditions before saving", async () => {
  const app = await fixture();
  const remote = store(1, "remote");
  remote.items["dummy-remote-0"].definition.rules[0] = { field: "title", value: "x".repeat(201) };
  await expect(app.bridge.handle({ type: "smart-vault-apply", state: remote, revision: app.revision })).rejects.toThrow();
  expect(app.save).not.toHaveBeenCalled();
  expect(app.data.smartPlaylistsV1).toEqual(emptySmartPlaylists());
});

it("rejects excess tombstones created by a local deletion during sync", async () => {
  const app = await fixture();
  const now = Date.now();
  app.data.smartPlaylistsV1 = { ...emptySmartPlaylists(), deleted: { "dummy-local-deleted": now } };
  const before = structuredClone(app.data.smartPlaylistsV1);
  const remote = { ...emptySmartPlaylists(), deleted: Object.fromEntries(
    Array.from({ length: 20000 }, (_, index) => [`dummy-remote-deleted-${index}`, now])) };
  expect(() => parseSmartVault(remote)).not.toThrow();
  await expect(app.bridge.handle({ type: "smart-vault-apply", state: remote, revision: app.revision })).rejects.toThrow("件数");
  expect(app.save).not.toHaveBeenCalled();
  expect(app.data.smartPlaylistsV1).toEqual(before);
});
