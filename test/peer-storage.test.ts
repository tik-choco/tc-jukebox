import { afterEach, expect, it, vi } from "vitest";
import { MAX_STORED_PEERS, PROTOCOL_VERSION } from "../src/core/constants";
import { tasteProfile } from "../src/core/features";
import { readLocal, writeLocal } from "../src/shared/storage";
import { createVaultSnapshot } from "../src/shared/vault-data";
import { vaultLocal } from "./vault-fixtures";

afterEach(() => vi.unstubAllGlobals());

function storage(peersProtocol?: number) {
  const peer = { id: "dummy-peer", name: "", profile: tasteProfile([]), tracks: [], lastSeen: 1, nearby: true };
  const values: Record<string, unknown> = {
    ...vaultLocal(), peersProtocol, peers: { [peer.id]: peer }, onlinePeerIds: [peer.id],
    consent: { version: 1, decidedAt: 1, global: "receive", autoImport: false, allSites: false },
    recommendations: [{ track: vaultLocal().library[0].track, score: 1, likedBy: 1, reasons: ["dummy"] }],
  };
  const set = vi.fn(async (patch: Record<string, unknown>) => { Object.assign(values, structuredClone(patch)); });
  const remove = vi.fn(async (keys: string[]) => { for (const key of keys) delete values[key]; });
  vi.stubGlobal("chrome", { storage: { local: { get: async () => structuredClone(values), set, remove } } });
  return { peer, values, set, remove };
}

it.each([undefined, 1, 2, 3, 4, 999])("discards peer profiles from protocol %s on every read and persists the startup migration", async version => {
  const { values, set } = storage(version);
  if (version === 2) {
    const peers = values.peers as Record<string, { profile: { vector: number[] } }>;
    peers["dummy-peer"].profile.vector = Array<number>(64).fill(0.125);
  }
  const library = structuredClone(values.library);
  const friends = structuredClone(values.friendState);
  const vault = createVaultSnapshot(await readLocal());
  const local = await readLocal();
  expect(local.peers).toEqual({});
  expect(local.recommendations).toEqual([]);
  expect(local.onlinePeerIds).toEqual([]);
  expect(local.library).toEqual(library);
  expect(set).not.toHaveBeenCalled();
  await readLocal({ migratePeers: true });
  expect(set).toHaveBeenCalledExactlyOnceWith({ peers: {}, peersProtocol: PROTOCOL_VERSION, recommendations: [], onlinePeerIds: [] });
  expect(values.library).toEqual(library);
  expect(values.friendState).toEqual(friends);
  expect(createVaultSnapshot(await readLocal())).toEqual(vault);
  await readLocal({ migratePeers: true });
  expect(set).toHaveBeenCalledOnce();
});

it("clears unversioned profiles once and preserves newly versioned peers across later startup reads", async () => {
  const { peer, values, set } = storage();
  await readLocal({ migratePeers: true });
  expect(values.peers).toEqual({});
  const received = { ...peer, id: "dummy-new-peer", name: "" };
  await writeLocal({ peers: { [received.id]: received } });
  expect(values.peersProtocol).toBe(PROTOCOL_VERSION);
  expect((await readLocal({ migratePeers: true })).peers).toEqual({ [received.id]: received });
  expect((await readLocal({ migratePeers: true })).peers).toEqual({ [received.id]: received });
  expect(set).toHaveBeenCalledTimes(2);
});

it("keeps compatible profiles and stamps subsequent peer writes", async () => {
  const { peer, set } = storage(PROTOCOL_VERSION);
  const local = await readLocal({ migratePeers: true });
  expect(local.peers[peer.id].profile).toEqual(peer.profile);
  expect(local.onlinePeerIds).toEqual([peer.id]);
  expect(local.recommendations).toHaveLength(1);
  expect(set).not.toHaveBeenCalled();
  await writeLocal({ peers: local.peers });
  expect(set).toHaveBeenCalledWith({ peers: local.peers, peersProtocol: PROTOCOL_VERSION });
});

it("drops a current-version peer whose vector has a different dimension", async () => {
  const { values } = storage(PROTOCOL_VERSION);
  const peers = values.peers as Record<string, { profile: { vector: number[] } }>;
  peers["dummy-peer"].profile.vector = Array<number>(64).fill(0.125);
  expect((await readLocal()).peers).toEqual({});
});

it("leaves cleared storage empty and keeps the peer version out of vault snapshots", async () => {
  const values: Record<string, unknown> = {};
  const set = vi.fn();
  vi.stubGlobal("chrome", { storage: { local: { get: async () => values, set } } });
  expect((await readLocal()).peers).toEqual({});
  expect(set).not.toHaveBeenCalled();
  const local = { ...vaultLocal(), peersProtocol: PROTOCOL_VERSION };
  expect(createVaultSnapshot(local)).not.toHaveProperty("peersProtocol");
});

it("evicts the oldest peer when writing the 51st peer and clears its derived state", async () => {
  const { peer, values } = storage(PROTOCOL_VERSION);
  const peers = Object.fromEntries(Array.from({ length: MAX_STORED_PEERS + 1 }, (_, index) => {
    const id = `dummy-peer-${index.toString().padStart(3, "0")}`;
    return [id, { ...peer, id, lastSeen: index + 1 }];
  }));
  await writeLocal({ peers, onlinePeerIds: Object.keys(peers) });
  expect(Object.keys(values.peers as object)).toHaveLength(50);
  expect(values.peers).not.toHaveProperty("dummy-peer-000");
  expect(values.onlinePeerIds).not.toContain("dummy-peer-000");
  expect(values.recommendations).toEqual([]);
  expect(Object.keys(peers)).toHaveLength(MAX_STORED_PEERS + 1);
});

it("trims 100 compatible peers on read and persists the newest 50 at startup", async () => {
  const { peer, values, set } = storage(PROTOCOL_VERSION);
  values.peers = Object.fromEntries(Array.from({ length: 100 }, (_, index) => {
    const id = `dummy-peer-${index.toString().padStart(3, "0")}`;
    return [id, { ...peer, id, lastSeen: index + 1 }];
  }));
  values.onlinePeerIds = ["dummy-peer-049", "dummy-peer-050", "dummy-peer-099"];
  const local = await readLocal();
  expect(Object.keys(local.peers).sort()).toEqual(Array.from({ length: 50 }, (_, index) => `dummy-peer-0${index + 50}`));
  expect(local.onlinePeerIds).toEqual(["dummy-peer-050", "dummy-peer-099"]);
  expect(local.recommendations).toEqual([]);
  expect(set).not.toHaveBeenCalled();
  await readLocal({ migratePeers: true });
  expect(values.peers).toEqual(local.peers);
  expect(values.onlinePeerIds).toEqual(local.onlinePeerIds);
  expect(values.recommendations).toEqual([]);
  expect(set).toHaveBeenCalledOnce();
});

it("rejects invalid lastSeen before applying the peer limit on read", async () => {
  const { peer, values } = storage(PROTOCOL_VERSION);
  values.peers = Object.fromEntries(Array.from({ length: MAX_STORED_PEERS }, (_, index) => {
    const id = `dummy-peer-${index.toString().padStart(3, "0")}`;
    return [id, { ...peer, id, lastSeen: index + 1 }];
  }));
  Object.assign(values.peers as object, { "dummy-invalid": { ...peer, id: "dummy-invalid", lastSeen: NaN } });
  const local = await readLocal();
  expect(Object.keys(local.peers)).toHaveLength(MAX_STORED_PEERS);
  expect(local.peers).toHaveProperty("dummy-peer-000");
  expect(local.peers).not.toHaveProperty("dummy-invalid");
});

it("retries a library write after removing the lyrics cache and keeps peers if the retry fits", async () => {
  const { peer, values, set, remove } = storage(PROTOCOL_VERSION);
  values.lyricsCache = { dummy: {} };
  set.mockRejectedValueOnce(new Error("QUOTA_BYTES quota exceeded"));
  const library = vaultLocal().library.map(entry => ({ ...entry, liked: true }));
  await expect(writeLocal({ library })).resolves.toEqual({ library });
  expect(remove).toHaveBeenCalledExactlyOnceWith(["lyricsCache", "lyricsTranslationCache"]);
  expect(remove.mock.invocationCallOrder[0]).toBeGreaterThan(set.mock.invocationCallOrder[0]);
  expect(remove.mock.invocationCallOrder[0]).toBeLessThan(set.mock.invocationCallOrder[1]);
  expect(set.mock.calls).toEqual([[{ library }], [{ library }]]);
  expect(values).toMatchObject({ library, peers: { [peer.id]: peer } });
  expect(values).not.toHaveProperty("lyricsCache");
});

it("can discard an incoming peer-only write without changing the library or friend data", async () => {
  const { peer, values, set } = storage(PROTOCOL_VERSION);
  const { library, friendState } = values;
  const peers = { [peer.id]: { ...peer, lastSeen: 2 } };
  const quota = new Error("QUOTA_BYTES quota exceeded");
  set.mockRejectedValueOnce(quota).mockRejectedValueOnce(quota);
  const cleared = { peers: {}, peersProtocol: PROTOCOL_VERSION, recommendations: [], onlinePeerIds: [] };
  await expect(writeLocal({ peers })).resolves.toEqual(cleared);
  expect(set.mock.calls).toEqual([[{ peers, peersProtocol: PROTOCOL_VERSION }], [{ peers, peersProtocol: PROTOCOL_VERSION }], [cleared]]);
  expect(values).toMatchObject({ ...cleared, library, friendState });
});

it.each([0, 1, 2])("propagates non-quota errors after %i quota failures without further eviction", async quotaFailures => {
  const { set, remove } = storage(PROTOCOL_VERSION);
  const error = new Error("storage unavailable");
  for (let i = 0; i < quotaFailures; i++) set.mockRejectedValueOnce(new Error("QUOTA_BYTES quota exceeded"));
  set.mockRejectedValueOnce(error);
  await expect(writeLocal({ library: [] })).rejects.toBe(error);
  expect(set).toHaveBeenCalledTimes(quotaFailures + 1);
  expect(remove).toHaveBeenCalledTimes(quotaFailures > 0 ? 1 : 0);
});

it("throws the original quota error if even the write with empty peers exceeds quota", async () => {
  const { peer, values, set, remove } = storage(PROTOCOL_VERSION);
  const error = new Error("QUOTA_BYTES quota exceeded");
  set.mockRejectedValueOnce(error).mockRejectedValue(new Error("QUOTA_BYTES"));
  await expect(writeLocal({ library: [] })).rejects.toBe(error);
  expect(set).toHaveBeenCalledTimes(3);
  expect(remove).toHaveBeenCalledExactlyOnceWith(["lyricsCache", "lyricsTranslationCache"]);
  expect(values).toMatchObject({ library: vaultLocal().library, peers: { [peer.id]: peer } });
});
