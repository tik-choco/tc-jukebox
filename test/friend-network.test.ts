import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDidIdentity } from "@tik-choco/mistseed/identity";
import type { DidIdentity, RoomEventHandler } from "@tik-choco/mistseed";
import { EVENT_RAW, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, DELIVERY_RELIABLE } from "@tik-choco/mistlib-web";
import { FriendNetwork } from "../src/offscreen/friend-network";
import { friendInviteDisplayKey, LISTEN_INVITE_LIFETIME_MS, shortDid } from "../src/shared/friends";
import type { FriendState } from "../src/shared/friends";
import { deriveInviteRoom, derivePairRoom, encodeInvite, parseInvite, randomSecret, requestMac, signFriendProof } from "../src/offscreen/friend-protocol";
import * as protocol from "../src/offscreen/friend-protocol";
import * as friendCrypto from "../src/offscreen/friend-crypto";
import { createFriendExchangeKey, deriveFriendApprovalKey, importFriendPairKey, openFriendPayload, sealFriendPayload, signFriendKeyOffer, verifyFriendKeyOffer } from "../src/offscreen/friend-crypto";
import type { FriendSealed } from "../src/offscreen/friend-crypto";

import { waitFor } from "./friend-test-clock";
import { songHash } from "../src/offscreen/ai-song-cipher";
import type { SongSharingHooks } from "../src/offscreen/ai-song-sharing";

const running: FriendNetwork[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => { running.splice(0).forEach(network => network.stop()); vi.restoreAllMocks(); vi.useRealTimers(); });
const song = { track: { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "曲", artist: "歌手", tags: ["rock"] }, liked: true, plays: 4 };

it("shares and revokes AI audio through authenticated encrypted pair messages", async () => {
  const { endpoints: [a, b], bus } = await setup();
  const audio = new Uint8Array([73, 68, 51, 0]);
  const sha256 = await songHash(audio), id = `ai:${sha256}`;
  const received = vi.fn(async () => {}), revoked = vi.fn(async () => {});
  let visibility = "friends";
  const hooks: SongSharingHooks = {
    ids: async () => [id], enabled: async () => true,
    get: async () => ({ id, title: "テストの曲", mime: "audio/mpeg", bytes: audio.length, partId: `f:${sha256}`, visibility }),
    read: async () => audio, receive: async () => {}, revoke: async () => {},
    store: async () => { throw new Error("dummy storage unavailable"); }, retrieve: async () => null,
  };
  a.network.setSongSharing(hooks);
  b.network.setSongSharing({ ...hooks, ids: async () => [], get: async () => undefined, receive: received, revoke: revoked });
  await a.network.shareSong(id);
  expect(received).not.toHaveBeenCalled();
  await connect(a, b, (await invite(a)).link);
  await waitFor(() => expect(received).toHaveBeenCalledTimes(1));
  expect(received).toHaveBeenCalledWith(a.identity.did, "招待者", expect.objectContaining({ id }), audio, expect.any(Function), false);
  expect(bus.sent.some(item => item.message.t === "ai-song-offer" || item.message.t === "ai-song-chunk")).toBe(false);
  visibility = "private";
  await a.network.revokeSong(id);
  await waitFor(() => expect(revoked).toHaveBeenCalledWith(a.identity.did, id));
});

it("processes an encrypted revoke while CID retrieval is pending", async () => {
  const { endpoints: [a, b] } = await setup();
  const audio = new Uint8Array([73, 68, 51, 0]), sha256 = await songHash(audio), id = `ai:${sha256}`;
  let visibility = "friends", finishRetrieve!: (bytes: Uint8Array | null) => void;
  const retrievePending = new Promise<Uint8Array | null>(resolve => { finishRetrieve = resolve; });
  const receive = vi.fn(async () => {}), revoke = vi.fn(async () => {}), retrieve = vi.fn(async () => retrievePending);
  const hooks: SongSharingHooks = {
    ids: async () => [id], enabled: async () => true,
    get: async () => ({ id, title: "曲", mime: "audio/mpeg", bytes: audio.length, partId: `f:${sha256}`, visibility }),
    read: async () => audio, receive: async () => {}, revoke: async () => {},
    store: async () => "dummy-cid", retrieve: async () => null,
  };
  a.network.setSongSharing(hooks);
  b.network.setSongSharing({ ...hooks, ids: async () => [], get: async () => undefined, retrieve, receive, revoke });
  await connect(a, b, (await invite(a)).link);
  await waitFor(() => expect(retrieve).toHaveBeenCalledOnce());
  visibility = "private";
  await a.network.revokeSong(id);
  await waitFor(() => expect(revoke).toHaveBeenCalledWith(a.identity.did, id));
  expect(receive).not.toHaveBeenCalled();
  finishRetrieve(null);
});

class FakeRooms {
  readonly members = new Map<string, Set<Endpoint>>();
  readonly sent: { from: string; to: string; room: string; message: Record<string, unknown> }[] = [];
  holdApprovals = false;
  readonly held: (() => void)[] = [];
  send(sender: Endpoint, to: string, payload: string, room: string): void {
    this.sent.push({ from: sender.id, to, room, message: JSON.parse(payload) });
    const deliver = () => {
      for (const endpoint of this.members.get(room) ?? []) if (endpoint !== sender && (!to || endpoint.id === to)) {
        queueMicrotask(() => endpoint.handlers.get(room)?.(EVENT_RAW, sender.id, payload));
      }
    };
    if (this.holdApprovals && JSON.parse(payload).t === "friend-approved") this.held.push(deliver);
    else deliver();
  }
}

class Endpoint {
  readonly handlers = new Map<string, RoomEventHandler>();
  readonly values = new Map<string, string>();
  readonly storage = {
    getItem: (key: string) => this.values.get(key) ?? null,
    setItem: (key: string, value: string) => { this.values.set(key, value); },
    removeItem: (key: string) => { this.values.delete(key); },
  };
  readonly node = {
    sendMessage: (to: string, payload: string, _delivery: typeof DELIVERY_RELIABLE, room: string) => this.bus.send(this, to, payload, room),
    updatePosition: () => {},
    isRoomJoined: (room: string) => this.bus.members.get(room)?.has(this) ?? false,
  };
  readonly manager = {
    ensureReady: async () => {},
    subscribe: (room: string, handler: RoomEventHandler) => { this.handlers.set(room, handler); return () => { this.handlers.delete(room); }; },
    acquire: (room: string) => {
      const peers = this.bus.members.get(room) ?? new Set<Endpoint>();
      this.bus.members.set(room, peers);
      for (const peer of peers) queueMicrotask(() => {
        peer.handlers.get(room)?.(EVENT_PEER_CONNECTED, this.id, null);
        this.handlers.get(room)?.(EVENT_PEER_CONNECTED, peer.id, null);
      });
      peers.add(this);
      return { ready: Promise.resolve(), release: () => {
        if (!peers.delete(this)) return;
        for (const peer of peers) queueMicrotask(() => peer.handlers.get(room)?.(EVENT_PEER_DISCONNECTED, this.id, null));
      } };
    },
  };
  state!: FriendState;
  network!: FriendNetwork;
  constructor(readonly bus: FakeRooms, readonly id: string, readonly identity: DidIdentity, readonly clock: () => number) {}
  async start(): Promise<void> {
    this.network = new FriendNetwork(this.node, this.manager, this.identity, this.id, this.storage, state => { this.state = state; }, this.clock);
    running.push(this.network);
    await this.network.start();
  }
}

async function setup(count = 2) {
  const bus = new FakeRooms();
  const endpoints: Endpoint[] = [];
  for (let i = 0; i < count; i++) {
    const endpoint = new Endpoint(bus, `dummy-node-${i}`, await createDidIdentity(), Date.now);
    await endpoint.start();
    endpoints.push(endpoint);
  }
  return { bus, endpoints, advance: (ms: number) => { vi.setSystemTime(Date.now() + ms); } };
}

async function invite(endpoint: Endpoint) {
  const reply = await endpoint.network.command({ type: "create", name: "招待者" });
  expect(reply.ok).toBe(true);
  if (!reply.ok || !reply.inviteId) throw new Error("Invite creation failed");
  const link = endpoint.values.get(friendInviteDisplayKey(reply.inviteId))!;
  const parsed = await parseInvite(link);
  if (!parsed) throw new Error("Invite parsing failed");
  return { id: reply.inviteId, link, parsed };
}

async function connect(a: Endpoint, b: Endpoint, link: string) {
  expect(await b.network.command({ type: "request", link, name: "申請者" })).toEqual({ ok: true });
  await waitFor(() => expect(a.state.pending.some(item => item.did === b.identity.did)).toBe(true));
  const pending = a.state.pending.find(item => item.did === b.identity.did)!;
  expect(await a.network.command({ type: "approve", id: pending.id })).toEqual({ ok: true });
  await waitFor(() => {
    expect(a.state.friends.find(item => item.did === b.identity.did)?.online).toBe(true);
    expect(b.state.friends.find(item => item.did === a.identity.did)?.online).toBe(true);
  });
}

async function sealed(pairKey: string, room: string, from: string, message: object): Promise<string> {
  return JSON.stringify({ t: "friend-sealed", v: 1, ...await sealFriendPayload(await importFriendPairKey(pairKey), room, from, JSON.stringify(message)) });
}

async function signedRequest(endpoint: Endpoint, room: string, secret: string) {
  return { t: "friend-req", v: 1, name: "申請者", proof: await signFriendProof(endpoint.identity, room, endpoint.id),
    mac: await requestMac(secret, endpoint.identity.did, room),
    keyOffer: await signFriendKeyOffer(endpoint.identity, await createFriendExchangeKey(), room, endpoint.id) };
}

async function waitForReceived(endpoint: Endpoint): Promise<void> {
  const queue = endpoint.network as unknown as {
    receiving: boolean; received: unknown[]; controls: Map<string, unknown>;
    enqueue(operation: () => Promise<void>): Promise<void>;
  };
  await queue.enqueue(async () => {});
  await waitFor(() => {
    expect(queue.receiving).toBe(false);
    expect(queue.received).toHaveLength(0);
    expect(queue.controls.size).toBe(0);
  });
}

async function pulse(endpoint: Endpoint): Promise<void> {
  const network = endpoint.network as unknown as { enqueue: (operation: () => Promise<void>) => Promise<void>; pulse: () => Promise<void> };
  await network.enqueue(() => network.pulse());
}

function acknowledged(endpoint: Endpoint, room: string): boolean {
  return (endpoint.network as unknown as { requestRetries: Map<string, { acknowledged: boolean }> }).requestRetries.get(room)?.acknowledged ?? false;
}

describe("DID authenticated friend network", { timeout: 20_000 }, () => {
  it("moves all eight concurrent applicants into pending through their scheduled retries within ninety seconds", async () => {
    const { endpoints: [owner, ...applicants], advance } = await setup(9);
    const created = await invite(owner);
    const room = await deriveInviteRoom(created.parsed.secret);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    await Promise.all(applicants.map((endpoint, i) => endpoint.network.command({ type: "request", link: created.link, name: `ダミー申請者${i}` })));
    await waitFor(() => expect(owner.state.pending).toHaveLength(5));
    await waitFor(() => expect(applicants.filter(endpoint => acknowledged(endpoint, room))).toHaveLength(5));
    advance(15_000);
    await Promise.all(applicants.map(endpoint => pulse(endpoint)));
    await waitFor(() => expect(owner.state.pending).toHaveLength(8));
    await waitFor(() => expect(applicants.every(endpoint => acknowledged(endpoint, room))).toBe(true));
  });

  it("admits eight simultaneous applicants within ninety seconds even when verified peers retry first", async () => {
    const { endpoints: [owner, ...applicants], advance } = await setup(9);
    const created = await invite(owner);
    const room = await deriveInviteRoom(created.parsed.secret);
    await Promise.all(applicants.map((endpoint, i) => endpoint.network.command({ type: "request", link: created.link, name: `ダミー申請者${i}` })));
    await waitFor(() => expect(owner.state.pending).toHaveLength(5));
    await waitFor(() => expect(applicants.every(endpoint => endpoint.bus.sent.some(entry => entry.from === endpoint.id && entry.message.t === "friend-req"))).toBe(true));
    // Lose the ACKs for scheduling purposes and replay the first five before the
    // remaining applicants. Their verified retries must leave all five new slots free.
    const requests = [...applicants].sort((a, b) => Number(owner.state.pending.some(item => item.did === b.identity.did)) - Number(owner.state.pending.some(item => item.did === a.identity.did))).map(endpoint => {
      const sent = endpoint.bus.sent.find(entry => entry.from === endpoint.id && entry.message.t === "friend-req")!;
      return { from: endpoint.id, payload: JSON.stringify(sent.message) };
    });
    advance(20_000);
    for (const request of requests) owner.handlers.get(room)!(EVENT_RAW, request.from, request.payload);
    await waitFor(() => expect(owner.state.pending).toHaveLength(8));
    await waitFor(() => expect(applicants.every(endpoint => acknowledged(endpoint, room))).toBe(true));
    expect(new Set(owner.state.pending.map(item => item.did))).toEqual(new Set(applicants.map(endpoint => endpoint.identity.did)));
  });

  it("jitters unacknowledged retries and switches authenticated pending requests to sixty-second status polls", async () => {
    const { bus, endpoints: [owner, applicant] } = await setup();
    const created = await invite(owner);
    const room = await deriveInviteRoom(created.parsed.secret);
    bus.holdApprovals = true;
    vi.spyOn(Math, "random").mockReturnValue(0.25);
    await applicant.network.command({ type: "request", link: created.link, name: "ダミー申請者" });
    await waitFor(() => expect(owner.state.pending).toHaveLength(1));
    const count = () => bus.sent.filter(entry => entry.from === applicant.id && entry.message.t === "friend-req").length;
    const first = count();
    await waitForReceived(owner);
    await vi.advanceTimersByTimeAsync(12_499);
    await pulse(applicant);
    expect(count()).toBe(first);
    await vi.advanceTimersByTimeAsync(1);
    await waitFor(() => expect(count()).toBe(first + 1));
    await waitForReceived(owner);
    bus.holdApprovals = false;
    bus.held.splice(0).forEach(deliver => deliver());
    await waitFor(() => expect(acknowledged(applicant, room)).toBe(true));
    await waitForReceived(applicant);
    await vi.advanceTimersByTimeAsync(59_999);
    await pulse(applicant);
    expect(count()).toBe(first + 1);
    await vi.advanceTimersByTimeAsync(1);
    await waitFor(() => expect(count()).toBe(first + 2));
    await waitForReceived(owner);
    await owner.network.command({ type: "approve", id: owner.state.pending[0].id });
    await waitFor(() => expect(applicant.state.friends).toHaveLength(1));
    await waitForReceived(applicant);
    await vi.advanceTimersByTimeAsync(60_000);
    await pulse(applicant);
    expect(count()).toBe(first + 2);
  });

  it("recovers a lost rejection on the next acknowledged status poll and stops retrying", async () => {
    const { bus, endpoints: [owner, applicant], advance } = await setup();
    const created = await invite(owner);
    const room = await deriveInviteRoom(created.parsed.secret);
    await applicant.network.command({ type: "request", link: created.link, name: "ダミー申請者" });
    await waitFor(() => expect(acknowledged(applicant, room)).toBe(true));
    bus.holdApprovals = true;
    await owner.network.command({ type: "reject", id: owner.state.pending[0].id });
    bus.held.length = 0;
    bus.holdApprovals = false;
    expect(applicant.state.outgoing[0].status).toBe("pending");
    advance(60_000);
    await pulse(applicant);
    await waitFor(() => expect(applicant.state.outgoing[0].status).toBe("rejected"));
    expect(owner.state.pending).toHaveLength(0);
    const count = bus.sent.filter(entry => entry.from === applicant.id && entry.message.t === "friend-req").length;
    advance(60_000);
    await pulse(applicant);
    expect(bus.sent.filter(entry => entry.from === applicant.id && entry.message.t === "friend-req")).toHaveLength(count);
  });

  it("two fake nodes invite, request, approve and fetch a playlist, and keep private capabilities outside snapshots", async () => {
    const { bus, endpoints: [a, b] } = await setup();
    a.network.publish(8, [song]);
    const created = await invite(a);
    await connect(a, b, created.link);
    await waitFor(() => expect(b.state.libraries[a.identity.did]?.tracks).toEqual([song]));
    expect(b.state.libraries[a.identity.did].rev).toBe(8);
    const privateState = JSON.parse(a.values.get("tc-jukebox:friends:v1")!);
    const pairKey = privateState.friends[0].pairKey;
    const snapshot = JSON.stringify(a.state);
    expect(snapshot).not.toContain(created.parsed.secret);
    expect(snapshot).not.toContain(pairKey);
    expect(snapshot).not.toContain(a.identity.privateKeyPkcs8);
    expect(JSON.stringify(bus.sent)).not.toContain(pairKey);
    expect(JSON.stringify(bus.sent)).not.toContain(song.track.title);
    expect(bus.sent.every(item => !["friend-ok", "friend-hello", "lib", "lib-req", "rev", "friend-bye"].includes(String(item.message.t)))).toBe(true);
    expect(bus.sent.every(item => item.room.startsWith("tcjb-inv-") || item.room.startsWith("tcjb-f-"))).toBe(true);
  });

  it("one invitation registers multiple people, rejection is authenticated and revocation releases the invitation", async () => {
    const { bus, endpoints: [a, b, c, d] } = await setup(4);
    const created = await invite(a);
    await connect(a, b, created.link);
    await connect(a, c, created.link);
    expect(a.state.friends).toHaveLength(2);
    expect(a.state.invites).toHaveLength(1);
    await d.network.command({ type: "request", link: created.link, name: "拒否する申請者" });
    await waitFor(() => expect(a.state.pending).toHaveLength(1));
    await a.network.command({ type: "reject", id: a.state.pending[0].id });
    await waitFor(() => expect(d.state.outgoing[0].status).toBe("rejected"));
    expect(d.state.friends).toHaveLength(0);
    await a.network.command({ type: "revoke", id: created.id });
    expect(a.state.invites).toHaveLength(0);
    expect(bus.members.get(await deriveInviteRoom(created.parsed.secret))?.has(a)).toBe(false);
    expect(a.values.has(friendInviteDisplayKey(created.id))).toBe(false);
  });

  it.each(["room", "peer", "MAC", "self DID"])("rejects a request with only the %s authentication binding broken", async broken => {
    const { endpoints: [a, b] } = await setup();
    const created = await invite(a);
    const room = await deriveInviteRoom(created.parsed.secret);
    const identity = broken === "self DID" ? a.identity : b.identity;
    const request = await signedRequest(b, room, created.parsed.secret);
    if (broken === "room") request.proof = await signFriendProof(b.identity, "dummy-other-room", b.id);
    if (broken === "peer") request.proof = await signFriendProof(b.identity, room, "dummy-other-node");
    if (broken === "MAC") request.mac = randomSecret();
    if (broken === "self DID") {
      request.proof = await signFriendProof(identity, room, b.id);
      request.mac = await requestMac(created.parsed.secret, identity.did, room);
      request.keyOffer = await signFriendKeyOffer(identity, await createFriendExchangeKey(), room, b.id);
    }
    // The offer is independently valid for the actual transport and claimed DID.
    expect(await verifyFriendKeyOffer(request.keyOffer, room, b.id, identity.did)).toBeDefined();
    const verify = vi.spyOn(protocol, "verifyFriendProof");
    const verifyMac = vi.spyOn(protocol, "verifyRequestMac");
    a.handlers.get(room)!(EVENT_RAW, b.id, JSON.stringify(request));
    await waitFor(() => {
      if (broken === "MAC") expect(verifyMac).toHaveResolvedWith(false);
      else expect(verify).toHaveResolvedWith(undefined);
    });
    expect(a.state.pending).toHaveLength(0);
  });

  it("puts a complete valid signed request into approval pending", async () => {
    const { endpoints: [a, b] } = await setup();
    const created = await invite(a);
    const room = await deriveInviteRoom(created.parsed.secret);
    a.handlers.get(room)!(EVENT_RAW, b.id, JSON.stringify(await signedRequest(b, room, created.parsed.secret)));
    await waitFor(() => expect(a.state.pending).toEqual([expect.objectContaining({ did: b.identity.did, name: "申請者" })]));
    expect(a.state.friends).toHaveLength(0);
  });

  it("rejects oversized ingress before verification and limits each invitation sender to one request per ten seconds", async () => {
    const { endpoints: [a, b], advance } = await setup();
    const created = await invite(a);
    const room = await deriveInviteRoom(created.parsed.secret);
    const request = await signedRequest(b, room, created.parsed.secret);
    const verify = vi.spyOn(protocol, "verifyFriendProof");
    a.handlers.get(room)!(EVENT_RAW, b.id, JSON.stringify({ ...request, padding: "x".repeat(4096) }));
    const multibyte = JSON.stringify({ ...request, padding: "招".repeat(1400) });
    expect(multibyte.length).toBeLessThan(4096);
    expect(new TextEncoder().encode(multibyte).byteLength).toBeGreaterThan(4096);
    a.handlers.get(room)!(EVENT_RAW, b.id, multibyte);
    a.handlers.get(room)!(EVENT_RAW, b.id, JSON.stringify(request));
    for (let i = 0; i < 30; i++) a.handlers.get(room)!(EVENT_RAW, b.id, JSON.stringify({ ...request, mac: randomSecret() }));
    await waitFor(() => expect(a.state.pending).toHaveLength(1));
    expect(verify).toHaveBeenCalledTimes(1);
    advance(10_000);
    a.handlers.get(room)!(EVENT_RAW, b.id, JSON.stringify({ ...request, mac: randomSecret() }));
    await waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
  });

  it("limits a whole invitation room to five requests per second across senders", async () => {
    const { endpoints: [a, b], advance } = await setup();
    const created = await invite(a);
    const room = await deriveInviteRoom(created.parsed.secret);
    const request = JSON.stringify(await signedRequest(b, room, created.parsed.secret));
    const verify = vi.spyOn(protocol, "verifyFriendProof");
    for (let i = 0; i < 20; i++) a.handlers.get(room)!(EVENT_RAW, `dummy-flood-${i}`, request);
    await waitFor(() => expect(verify).toHaveBeenCalledTimes(5));
    advance(1000);
    a.handlers.get(room)!(EVENT_RAW, "dummy-after-window", request);
    await waitFor(() => expect(verify).toHaveBeenCalledTimes(6));
    expect(a.state.pending).toHaveLength(0);
  });

  it("reuses verification results for identical valid and invalid requests after the ingress window", async () => {
    const { endpoints: [a, b], advance } = await setup();
    const created = await invite(a);
    const room = await deriveInviteRoom(created.parsed.secret);
    const request = await signedRequest(b, room, created.parsed.secret);
    const verify = vi.spyOn(protocol, "verifyFriendProof");
    const offer = vi.spyOn(friendCrypto, "verifyFriendKeyOffer");
    const verifyMac = vi.spyOn(protocol, "verifyRequestMac");
    const decode = vi.spyOn(protocol, "decodeFriendMessage");
    const deliver = (value: object) => {
      const payload = JSON.stringify(value);
      a.handlers.get(room)!(EVENT_RAW, b.id, payload);
      return payload;
    };
    deliver(request);
    await waitFor(() => expect(a.state.pending).toHaveLength(1));
    expect(verify).toHaveBeenCalledTimes(1);
    expect(offer).toHaveBeenCalledTimes(1);
    advance(10_000);
    decode.mockClear();
    const replay = deliver(request);
    await waitFor(() => expect(decode).toHaveBeenCalledWith(replay));
    await waitForReceived(a);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(offer).toHaveBeenCalledTimes(1);
    const otherOffer = await signFriendKeyOffer(b.identity, await createFriendExchangeKey(), room, b.id);
    advance(10_000);
    deliver({ ...request, keyOffer: { ...request.keyOffer, publicKey: otherOffer.publicKey } });
    await waitFor(() => expect(offer).toHaveResolvedWith(undefined));
    expect(verify).toHaveBeenCalledTimes(2);
    const invalid = { ...request, mac: randomSecret() };
    advance(10_000);
    deliver(invalid);
    await waitFor(() => expect(verifyMac).toHaveResolvedWith(false));
    expect(verify).toHaveBeenCalledTimes(3);
    advance(10_000);
    decode.mockClear();
    const invalidReplay = deliver(invalid);
    await waitFor(() => expect(decode).toHaveBeenCalledWith(invalidReplay));
    await waitForReceived(a);
    expect(verify).toHaveBeenCalledTimes(3);
    expect(offer).toHaveBeenCalledTimes(2);
    expect(a.state.pending).toHaveLength(1);
  });

  it("bounds a flooded receive queue and prioritizes revocation and friend removal", async () => {
    const { endpoints: [a, b, c], advance } = await setup(3);
    const created = await invite(a);
    await connect(a, b, created.link);
    const room = await deriveInviteRoom(created.parsed.secret);
    const request = await signedRequest(c, room, created.parsed.secret);
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const original = protocol.verifyFriendProof;
    const verify = vi.spyOn(protocol, "verifyFriendProof").mockImplementationOnce(async (...args) => {
      await blocked;
      return original(...args);
    });
    a.handlers.get(room)!(EVENT_RAW, c.id, JSON.stringify(request));
    await waitFor(() => expect(verify).toHaveBeenCalledTimes(1));
    for (let i = 0; i < 400; i++) {
      advance(10_000);
      a.handlers.get(room)!(EVENT_RAW, c.id, JSON.stringify({ ...request, mac: randomSecret() }));
    }
    const received = (a.network as unknown as { received: unknown[] }).received;
    expect(received.length).toBeGreaterThan(0);
    // One verification is already in flight, so the waiting backlog has 255 slots.
    expect(received).toHaveLength(255);
    const revoke = a.network.command({ type: "revoke", id: created.id });
    const remove = a.network.command({ type: "remove", did: b.identity.did });
    release();
    expect(await revoke).toEqual({ ok: true });
    expect(await remove).toEqual({ ok: true });
    expect(verify.mock.calls.length).toBeLessThan(5);
    expect(a.state.invites).toHaveLength(0);
    expect(a.state.pending).toHaveLength(0);
    expect(a.state.friends).toHaveLength(0);
    expect(a.handlers.has(room)).toBe(false);
  });

  it("rejects self invitation commands and DID mismatches in friend-hello", async () => {
    const { bus, endpoints: [a, b, c] } = await setup(3);
    const created = await invite(a);
    expect((await a.network.command({ type: "request", link: created.link, name: "自分" })).ok).toBe(false);
    await connect(a, b, created.link);
    const saved = JSON.parse(a.values.get("tc-jukebox:friends:v1")!);
    const pair = await derivePairRoom(a.identity.did, b.identity.did, saved.friends[0].pairKey);
    const before = bus.sent.length;
    const hello = { t: "friend-hello", v: 1, proof: await signFriendProof(c.identity, pair, c.id), rev: 55 };
    const libraryRequest = { t: "lib-req", v: 1 };
    const decode = vi.spyOn(protocol, "decodeFriendMessage");
    a.handlers.get(pair)!(EVENT_RAW, c.id, await sealed(saved.friends[0].pairKey, pair, c.id, hello));
    a.handlers.get(pair)!(EVENT_RAW, c.id, await sealed(saved.friends[0].pairKey, pair, c.id, libraryRequest));
    await waitFor(() => {
      expect(decode).toHaveBeenCalledWith(JSON.stringify(hello));
      expect(decode).toHaveBeenCalledWith(JSON.stringify(libraryRequest));
    });
    await waitForReceived(a);
    expect(bus.sent.slice(before).filter(item => item.to === c.id)).toHaveLength(0);
  });

  it("delivers a listen-together invite from an authenticated friend and keeps its secret out of snapshots", async () => {
    const { bus, endpoints: [a, b, c], advance } = await setup(3);
    const created = await invite(a);
    await connect(a, b, created.link);
    const secret = randomSecret();
    expect(await a.network.inviteToListen(c.identity.did, secret)).toBe(false);
    expect(await a.network.inviteToListen(b.identity.did, secret)).toBe(true);
    await waitFor(() => expect(b.state.listenInvites).toEqual([{ did: a.identity.did, receivedAt: Date.now() }]));
    for (const exposed of [b.state, bus.sent, [...b.values]]) expect(JSON.stringify(exposed)).not.toContain(secret);

    // A different peer, a malformed secret and a quick repeat do not replace it.
    const { pairKey } = JSON.parse(a.values.get("tc-jukebox:friends:v1")!).friends[0];
    const pair = await derivePairRoom(a.identity.did, b.identity.did, pairKey);
    const receive = b.handlers.get(pair)!;
    const message = { t: "listen-invite", v: 1, secret: randomSecret() };
    advance(6_000);
    receive(EVENT_RAW, c.id, await sealed(pairKey, pair, c.id, message));
    receive(EVENT_RAW, a.id, await sealed(pairKey, pair, a.id, { ...message, secret: "short" }));
    receive(EVENT_RAW, a.id, JSON.stringify(message));
    await waitForReceived(b);
    expect(b.network.takeListenInvite(a.identity.did)).toBe(secret);
    expect(b.state.listenInvites).toBeUndefined();
    expect(b.network.takeListenInvite(a.identity.did)).toBeUndefined();

    expect(await a.network.inviteToListen(b.identity.did, secret)).toBe(true);
    expect(await a.network.inviteToListen(b.identity.did, message.secret)).toBe(true);
    await waitFor(() => expect(b.state.listenInvites).toHaveLength(1));
    await waitForReceived(b);
    expect(b.network.takeListenInvite(a.identity.did)).toBe(secret);
    expect(await a.network.inviteToListen(b.identity.did, secret)).toBe(true);
    await waitForReceived(b);
    expect(b.state.listenInvites).toBeUndefined();

    advance(6_000);
    expect(await a.network.inviteToListen(b.identity.did, secret)).toBe(true);
    await waitFor(() => expect(b.state.listenInvites).toHaveLength(1));
    advance(LISTEN_INVITE_LIFETIME_MS);
    expect(b.network.takeListenInvite(a.identity.did)).toBeUndefined();
  });

  it("drops a listen-together invite when its sender is removed", async () => {
    const { endpoints: [a, b] } = await setup();
    await connect(a, b, (await invite(a)).link);
    expect(await a.network.inviteToListen(b.identity.did, randomSecret())).toBe(true);
    await waitFor(() => expect(b.state.listenInvites).toHaveLength(1));
    expect(await b.network.command({ type: "remove", did: a.identity.did })).toEqual({ ok: true });
    expect(b.state.listenInvites).toBeUndefined();
    expect(b.network.takeListenInvite(a.identity.did)).toBeUndefined();
  });

  it("rate limits libraries per DID for 30 seconds, then refreshes a changed revision", async () => {
    const { bus, endpoints: [a, b], advance } = await setup();
    a.network.publish(1, [song]);
    const created = await invite(a);
    await connect(a, b, created.link);
    await waitFor(() => expect(b.state.libraries[a.identity.did]?.rev).toBe(1));
    const saved = JSON.parse(a.values.get("tc-jukebox:friends:v1")!);
    const pair = await derivePairRoom(a.identity.did, b.identity.did, saved.friends[0].pairKey);
    const count = () => bus.sent.filter(item => item.from === a.id && item.to === b.id && item.message.t === "friend-sealed").length;
    const previous = count();
    a.handlers.get(pair)!(EVENT_RAW, b.id, await sealed(saved.friends[0].pairKey, pair, b.id, { t: "lib-req", v: 1 }));
    await waitForReceived(a);
    expect(count()).toBe(previous);
    advance(30_000);
    a.network.publish(2, [{ ...song, liked: false }]);
    await waitFor(() => expect(b.state.libraries[a.identity.did]?.rev).toBe(2));
    expect(count()).toBe(previous + 2);
  });

  it("restores rooms and cached playlists on restart, then removes both sides with authenticated bye", async () => {
    const { bus, endpoints: [a, b] } = await setup();
    a.network.publish(1, [song]);
    const created = await invite(a);
    await connect(a, b, created.link);
    await waitFor(() => expect(b.state.libraries[a.identity.did]?.tracks).toHaveLength(1));
    b.network.stop();
    await b.start();
    expect(b.state.libraries[a.identity.did].tracks).toEqual([song]);
    // The bye is authenticated, so a must have processed b's disconnect and
    // re-authenticated b's new session before it can accept the removal.
    await waitForReceived(a);
    await waitFor(() => {
      expect(b.state.friends[0].online).toBe(true);
      expect(a.state.friends[0].online).toBe(true);
    });
    await b.network.command({ type: "remove", did: a.identity.did });
    await waitFor(() => expect(a.state.friends).toHaveLength(0));
    expect(b.state.friends).toHaveLength(0);
    expect(a.state.libraries[b.identity.did]).toBeUndefined();
    expect(b.state.libraries[a.identity.did]).toBeUndefined();
    expect(a.state.removed).toEqual([{ did: b.identity.did, name: "申請者", at: expect.any(Number) }]);
    expect(bus.sent.some(item => item.message.t === "friend-sealed" && item.to === a.id)).toBe(true);
  });

  it("refuses approval after the original invitation expiry", async () => {
    const { endpoints: [a, b], advance } = await setup();
    const created = await invite(a);
    await b.network.command({ type: "request", name: "申請者", link: created.link });
    await waitFor(() => expect(a.state.pending).toHaveLength(1));
    advance(7 * 24 * 60 * 60 * 1000 + 1);
    expect((await a.network.command({ type: "approve", id: a.state.pending[0].id })).ok).toBe(false);
    expect(a.state.friends).toHaveLength(0);
  });

  it.each(["name", "did", "exp", "secret"])("rejects a valid-format altered invitation %s before preview or request", async field => {
    const { endpoints: [a, b] } = await setup();
    const created = await invite(a);
    const changes = { name: { name: "改ざんされた名前" }, did: { did: b.identity.did },
      exp: { exp: created.parsed.exp - 60_000 }, secret: { secret: randomSecret() } };
    const altered = encodeInvite({ ...created.parsed, ...changes[field as keyof typeof changes] });
    expect(await b.network.command({ type: "preview", link: altered })).toEqual({ ok: false, errorCode: "friendsInvalidInvite", error: "friendsInvalidInvite" });
    expect(await b.network.command({ type: "request", name: "申請者", link: altered })).toEqual({ ok: false, errorCode: "friendsInvalidInvite", error: "friendsInvalidInvite" });
    expect(a.state.pending).toHaveLength(0);
    expect(b.state.outgoing).toHaveLength(0);
    expect(b.state.friends).toHaveLength(0);
  });

  it("prevents another holder of the same invite from decrypting a pair key or friend playlist", async () => {
    const { bus, endpoints: [a, b, c] } = await setup(3);
    a.network.publish(1, [song]);
    const created = await invite(a);
    await connect(a, b, created.link);
    await waitFor(() => expect(b.state.libraries[a.identity.did]?.rev).toBe(1));
    const approval = bus.sent.filter(item => item.from === a.id && item.to === b.id && item.message.t === "friend-approved").at(-1)!;
    const peerPublic = await verifyFriendKeyOffer(approval.message.keyOffer, approval.room, a.id, a.identity.did);
    expect(peerPublic).toBeDefined();
    const outsiderKeys = await createFriendExchangeKey();
    const outsiderKey = await deriveFriendApprovalKey(outsiderKeys.privateKey, peerPublic!, approval.room);
    expect(await openFriendPayload(outsiderKey, approval.room, a.id, approval.message as unknown as FriendSealed)).toBeUndefined();
    const encrypted = bus.sent.find(item => item.from === a.id && item.message.t === "friend-sealed")!;
    expect(await openFriendPayload(await importFriendPairKey(randomSecret()), encrypted.room, a.id, encrypted.message as unknown as FriendSealed)).toBeUndefined();
    expect(c.state.friends).toHaveLength(0);
    expect(c.state.libraries).toEqual({});
  });

  it("converges on one pair key when both people approve cross invitations simultaneously", async () => {
    const { bus, endpoints: [a, b] } = await setup();
    const first = await invite(a);
    const second = await invite(b);
    await a.network.command({ type: "request", name: "A", link: second.link });
    await b.network.command({ type: "request", name: "B", link: first.link });
    await waitFor(() => {
      expect(a.state.pending).toHaveLength(1);
      expect(b.state.pending).toHaveLength(1);
    });
    bus.holdApprovals = true;
    await Promise.all([
      a.network.command({ type: "approve", id: a.state.pending[0].id }),
      b.network.command({ type: "approve", id: b.state.pending[0].id }),
    ]);
    const keyA = JSON.parse(a.values.get("tc-jukebox:friends:v1")!).friends[0].pairKey;
    const keyB = JSON.parse(b.values.get("tc-jukebox:friends:v1")!).friends[0].pairKey;
    expect(keyA).not.toBe(keyB);
    bus.holdApprovals = false;
    bus.held.splice(0).forEach(deliver => deliver());
    await waitFor(() => {
      expect(a.state.friends[0].online).toBe(true);
      expect(b.state.friends[0].online).toBe(true);
    });
    expect(JSON.parse(a.values.get("tc-jukebox:friends:v1")!).friends[0].pairKey).toBe([keyA, keyB].sort()[0]);
    expect(JSON.parse(b.values.get("tc-jukebox:friends:v1")!).friends[0].pairKey).toBe([keyA, keyB].sort()[0]);
  });

  it("uses language-neutral shortened DID fallback when invite or request name is blank", async () => {
    const { endpoints: [a, b] } = await setup();
    const created = await a.network.command({ type: "create", name: "   " });
    expect(created.ok).toBe(true);
    if (!created.ok || !created.inviteId) throw new Error("Invite creation failed");
    const link = a.values.get(friendInviteDisplayKey(created.inviteId))!;
    const parsed = await parseInvite(link);
    expect(parsed?.name).toBe(shortDid(a.identity.did));

    expect(await b.network.command({ type: "request", link, name: "" })).toEqual({ ok: true });
    await waitFor(() => expect(a.state.pending.some(item => item.did === b.identity.did)).toBe(true));
    const pending = a.state.pending.find(item => item.did === b.identity.did)!;
    expect(pending.name).toBe(shortDid(b.identity.did));
    expect(await a.network.command({ type: "approve", id: pending.id })).toEqual({ ok: true });
    await waitFor(() => {
      expect(a.state.friends.find(item => item.did === b.identity.did)?.name).toBe(shortDid(b.identity.did));
      expect(b.state.friends.find(item => item.did === a.identity.did)?.name).toBe(shortDid(a.identity.did));
    });
  });
});
