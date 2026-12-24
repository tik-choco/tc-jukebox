import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDidIdentity } from "@tik-choco/mistseed/identity";
import type { RoomEventHandler } from "@tik-choco/mistseed";
import { EVENT_ALL_CONNECTIONS_LOST, EVENT_NEIGHBORS, EVENT_RAW, EVENT_ROOM_JOIN_FAILED, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED } from "@tik-choco/mistlib-web";
import { FriendNetwork } from "../src/offscreen/friend-network";
import { friendInviteDisplayKey } from "../src/shared/friends";
import * as protocol from "../src/offscreen/friend-protocol";
import { createFriendExchangeKey, importFriendPairKey, sealFriendPayload, exportFriendExchangeKey } from "../src/offscreen/friend-crypto";

import { waitFor } from "./friend-test-clock";

const running: FriendNetwork[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => { running.splice(0).forEach(network => network.stop()); vi.restoreAllMocks(); vi.useRealTimers(); });

async function setup() {
  let joined = false;
  const values = new Map<string, string>();
  const handlers = new Map<string, RoomEventHandler>();
  const release = vi.fn(() => { joined = false; });
  const acquire = vi.fn((_room: string) => {
    joined = true;
    return { ready: Promise.resolve(), release };
  });
  const network = new FriendNetwork({
    isRoomJoined: () => joined, sendMessage: () => {}, updatePosition: () => {},
  }, {
    ensureReady: async () => {}, acquire,
    subscribe: (room, handler) => { handlers.set(room, handler); return () => { handlers.delete(room); }; },
  }, await createDidIdentity(), "dummy-recovery-owner", {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
  }, () => {}, Date.now);
  running.push(network);
  await network.start();
  const created = await network.command({ type: "create", name: "ダミー招待者" });
  if (!created.ok || !created.inviteId) throw new Error("Invite creation failed");
  const invite = await protocol.parseInvite(values.get(friendInviteDisplayKey(created.inviteId))!);
  if (!invite) throw new Error("Invite parsing failed");
  const room = await protocol.deriveInviteRoom(invite.secret);
  const internals = network as unknown as {
    receiving: boolean; received: unknown[]; controls: Map<string, unknown>;
    pulse(): Promise<void>;
    rooms: Map<string, { ready: boolean; lease?: unknown }>;
  };
  await waitFor(() => expect(internals.rooms.get(room)?.ready).toBe(true));
  return { network, internals, invite, room, handlers, acquire, release,
    advance: (ms: number) => { vi.setSystemTime(Date.now() + ms); }, lose: () => { joined = false; } };
}

describe("friend room control and lease recovery", { timeout: 20_000 }, () => {
  it("keeps the latest control order and drops only data preceding that peer's disconnect", async () => {
    const { network, internals, room, handlers } = await setup();
    const peer = await createDidIdentity();
    const from = "dummy-recovery-friend";
    const key = await importFriendPairKey(protocol.randomSecret());
    const debug = network as unknown as {
      rooms: Map<string, { kind: string; did?: string; key?: CryptoKey }>;
      saved: { friends: { did: string; name: string; pairKey: string; addedAt: number }[] };
      authenticated: Map<string, string>;
      enqueue(operation: () => Promise<void>): Promise<void>;
      event(received: { type: number; from: string }): Promise<void>;
    };
    Object.assign(debug.rooms.get(room)!, { kind: "friend", did: peer.did, key });
    debug.saved.friends.push({ did: peer.did, name: "ダミーフレンド", pairKey: protocol.randomSecret(), addedAt: Date.now() });
    const hello = { t: "friend-hello", v: 1 };
    const payload = JSON.stringify({ t: "friend-sealed", v: 1,
      ...await sealFriendPayload(key, room, from, await protocol.signFriendFrame(peer, { room, from, to: "" }, JSON.stringify(hello))) });
    let unblock!: () => void;
    const blocked = new Promise<void>(resolve => { unblock = resolve; });
    const waiting = debug.enqueue(() => blocked);
    const events = vi.spyOn(debug, "event");
    const receive = handlers.get(room)!;
    receive(EVENT_RAW, "dummy-other-peer", "{}");
    receive(EVENT_RAW, from, payload);
    receive(EVENT_RAW, "dummy-unrelated-peer", "{}");
    receive(EVENT_PEER_CONNECTED, from, null);
    receive(EVENT_PEER_DISCONNECTED, from, null);
    receive(EVENT_PEER_CONNECTED, from, null);
    expect(internals.received).toEqual([expect.objectContaining({ from: "dummy-unrelated-peer" })]);
    unblock();
    await waiting;
    await waitFor(() => {
      expect(internals.receiving).toBe(false);
      expect(internals.received).toHaveLength(0);
    });
    expect(events.mock.calls.map(([event]) => [event.type, event.from])).toEqual([
      [EVENT_RAW, "dummy-other-peer"],
      [EVENT_PEER_DISCONNECTED, from],
      [EVENT_PEER_CONNECTED, from],
      [EVENT_RAW, "dummy-unrelated-peer"],
    ]);
    expect(debug.authenticated.has(`${room}\n${from}`)).toBe(false);
    receive(EVENT_RAW, from, payload);
    await waitFor(() => expect(debug.authenticated.get(`${room}\n${from}`)).toBe(peer.did));
  });

  it.each([EVENT_ALL_CONNECTIONS_LOST, EVENT_ROOM_JOIN_FAILED, EVENT_NEIGHBORS])(
    "processes control event %s through a full data queue and rejoins", async type => {
      const { internals, invite, room, handlers, acquire, release, advance, lose } = await setup();
      const identity = await createDidIdentity();
      const from = "dummy-recovery-applicant";
      const request = { t: "friend-req", v: 1, name: "ダミー申請者",
        mac: await protocol.requestMac(invite.secret, identity.did, room),
        publicKey: await exportFriendExchangeKey((await createFriendExchangeKey()).publicKey) };
      const signed = (message: object) => protocol.signFriendFrame(identity, { room, from, to: "" }, JSON.stringify(message));
      let unblock!: () => void;
      const blocked = new Promise<void>(resolve => { unblock = resolve; });
      const verify = vi.spyOn(protocol, "verifyFriendFrame").mockImplementationOnce(async () => {
        await blocked;
        return { reason: "authentication" };
      });
      const receive = handlers.get(room)!;
      receive(EVENT_RAW, from, await signed(request));
      await waitFor(() => expect(verify).toHaveBeenCalledTimes(1));
      for (let i = 0; i < 300; i++) {
        advance(10_000);
        receive(EVENT_RAW, from, await signed({ ...request, mac: protocol.randomSecret() }));
      }
      expect(internals.received).toHaveLength(255);
      // Teardown can itself deliver a late failure notification for this lease.
      release.mockImplementationOnce(() => { receive(EVENT_ROOM_JOIN_FAILED, "", null); });
      lose();
      receive(type, "", null);
      expect(internals.controls.size).toBe(1);
      unblock();
      await waitFor(() => {
        expect(release).toHaveBeenCalledTimes(1);
        expect(internals.receiving).toBe(false);
        expect(internals.received).toHaveLength(0);
      });
      expect(verify).toHaveBeenCalledTimes(1);
      expect(internals.rooms.get(room)?.lease).toBeUndefined();
      advance(1000);
      await internals.pulse();
      await waitFor(() => expect(internals.rooms.get(room)?.ready).toBe(true));
      expect(acquire).toHaveBeenCalledTimes(2);
    },
  );

  it("detects silent room loss and uses capped exponential retry delays", async () => {
    const { internals, room, acquire, release, advance, lose } = await setup();
    advance(60_000);
    await internals.pulse();
    expect(release).not.toHaveBeenCalled();
    lose();
    await internals.pulse();
    expect(release).toHaveBeenCalledTimes(1);
    expect(internals.rooms.get(room)?.lease).toBeUndefined();
    const successfulAcquire = acquire.getMockImplementation()!;
    acquire.mockImplementation(() => { throw new Error("dummy temporary join failure"); });
    for (const delay of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
      const before = acquire.mock.calls.length;
      advance(delay - 1);
      await internals.pulse();
      expect(acquire).toHaveBeenCalledTimes(before);
      advance(1);
      await internals.pulse();
      expect(acquire).toHaveBeenCalledTimes(before + 1);
    }
    acquire.mockImplementation(successfulAcquire);
    advance(60_000);
    await internals.pulse();
    await waitFor(() => expect(internals.rooms.get(room)?.ready).toBe(true));
    await internals.pulse();
    expect(internals.rooms.get(room)?.lease).toBeDefined();
  });

  it("keeps an in-progress join through a topology refresh and releases it if readiness times out", async () => {
    const { internals, room, acquire, release, advance, lose, handlers } = await setup();
    lose();
    await internals.pulse();
    acquire.mockImplementation(() => ({ ready: new Promise<void>(() => {}), release }));
    advance(1000);
    await internals.pulse();
    expect(internals.rooms.get(room)?.lease).toBeDefined();
    handlers.get(room)!(EVENT_NEIGHBORS, "", null);
    await waitFor(() => expect(internals.receiving).toBe(false));
    advance(59_999);
    await internals.pulse();
    expect(release).toHaveBeenCalledTimes(1);
    advance(1);
    await internals.pulse();
    expect(release).toHaveBeenCalledTimes(2);
    expect(internals.rooms.get(room)?.lease).toBeUndefined();
  });

  it("stops reacquiring an unavailable invitation room after ten retries", async () => {
    const { internals, room, acquire, advance, lose } = await setup();
    lose();
    await internals.pulse();
    acquire.mockImplementation(() => { throw new Error("no signaling relay available"); });
    for (const delay of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000, 60000]) {
      advance(delay);
      await internals.pulse();
    }
    expect(acquire).toHaveBeenCalledTimes(11);
    for (let pulse = 0; pulse < 10; pulse++) {
      advance(60_000);
      await internals.pulse();
    }
    expect(acquire).toHaveBeenCalledTimes(11);
    expect(internals.rooms.get(room)?.lease).toBeUndefined();
  });
});

describe("friend control queue bound", { timeout: 20_000 }, () => {
  it("caps per-peer control notifications while keeping room-level loss and disconnects", async () => {
    const { network, internals, room, handlers } = await setup();
    const debug = network as unknown as {
      rooms: Map<string, { kind: string }>;
      enqueue(operation: () => Promise<void>): Promise<void>;
    };
    Object.assign(debug.rooms.get(room)!, { kind: "friend" });
    let unblock!: () => void;
    const blocked = new Promise<void>(resolve => { unblock = resolve; });
    const waiting = debug.enqueue(() => blocked);
    const receive = handlers.get(room)!;
    // 先に 1 件流して受信処理中にし、以降の通知を制御キューに溜める
    receive(EVENT_PEER_CONNECTED, "dummy-first-peer", null);
    for (let i = 0; i < 10_000; i++) receive(EVENT_PEER_CONNECTED, `dummy-flood-peer-${i}`, null);
    expect(internals.controls.size).toBeLessThanOrEqual(128);
    receive(EVENT_PEER_DISCONNECTED, "dummy-leaving-peer", null);
    receive(EVENT_ALL_CONNECTIONS_LOST, "", null);
    for (let i = 0; i < 1000; i++) receive(EVENT_PEER_CONNECTED, `dummy-late-peer-${i}`, null);
    const kept = [...internals.controls.values()] as { type: number; from: string }[];
    expect(internals.controls.size).toBeLessThanOrEqual(129);
    expect(kept.some(item => item.type === EVENT_ALL_CONNECTIONS_LOST)).toBe(true);
    expect(kept.some(item => item.type === EVENT_PEER_DISCONNECTED && item.from === "dummy-leaving-peer")).toBe(true);
    unblock();
    await waiting;
  });
});
