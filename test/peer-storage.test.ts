import { afterEach, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION } from "../src/core/constants";
import { tasteProfile } from "../src/core/features";
import { readLocal, writeLocal } from "../src/shared/storage";
import { createVaultSnapshot } from "../src/shared/vault-data";
import { vaultLocal } from "./vault-fixtures";

afterEach(() => vi.unstubAllGlobals());

function storage(peersProtocol?: number) {
  const peer = { id: "dummy-peer", name: "匿名のリスナー dummy-pe", profile: tasteProfile([]), tracks: [], lastSeen: 1, nearby: true };
  const values: Record<string, unknown> = {
    ...vaultLocal(), peersProtocol, peers: { [peer.id]: peer }, onlinePeerIds: [peer.id],
    consent: { version: 1, decidedAt: 1, global: "receive", autoImport: false, allSites: false },
    recommendations: [{ track: vaultLocal().library[0].track, score: 1, likedBy: 1, reasons: ["dummy"] }],
  };
  const set = vi.fn(async (patch: Record<string, unknown>) => { Object.assign(values, structuredClone(patch)); });
  vi.stubGlobal("chrome", { storage: { local: { get: async () => structuredClone(values), set } } });
  return { peer, values, set };
}

it.each([undefined, 1, 2, 999])("discards peer profiles from protocol %s on every read and persists the startup migration", async version => {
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
  const received = { ...peer, id: "dummy-new-peer", name: "匿名のリスナー dummy-ne" };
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
