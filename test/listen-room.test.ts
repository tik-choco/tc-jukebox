import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDidIdentity } from "@tik-choco/mistseed/identity";
import type { DidIdentity } from "@tik-choco/mistseed/identity";
import type { RoomEventHandler } from "@tik-choco/mistseed";
import { DELIVERY_RELIABLE, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from "@tik-choco/mistlib-web";
import { createListenRoom, reduceListenRoom, signHandover, signListenFrame } from "../src/core/listen-together";
import type { ListenAction, ListenRoomState } from "../src/core/listen-together";
import { deriveListenRoom, encodeListenInvite, HANDOVER_TIMEOUT_MS, LISTEN_TICK_MS, ListenRoom, parseListenInvite } from "../src/offscreen/listen-room";
import { randomSecret } from "../src/offscreen/friend-protocol";
import type { ListenSync, ListenView } from "../src/shared/listen";
import type { Track } from "../src/core/types";
import { waitFor } from "./friend-test-clock";

const track: Track = { id: "yt:abcdefghijk", youtubeId: "abcdefghijk", title: "曲", artist: "歌手", tags: [] };
const running: ListenRoom[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => { running.splice(0).forEach(room => room.leave()); vi.useRealTimers(); });

class Bus {
  readonly rooms = new Map<string, Set<Endpoint>>();
  readonly sent: { from: string; type: string; message: Record<string, unknown> }[] = [];
  readonly payloads: { from: string; type: string; payload: string }[] = [];
  private readonly offline = new Set<Endpoint>();
  reaches(a: Endpoint, b: Endpoint) { return !this.offline.has(a) && !this.offline.has(b); }
  /** Cuts a peer off from the others, or reconnects it. Every side stays joined to the room. */
  link(endpoint: Endpoint, connected: boolean) {
    if (connected) this.offline.delete(endpoint);
    for (const [room, peers] of this.rooms) for (const peer of peers) {
      if (peer === endpoint || !this.reaches(peer, endpoint)) continue;
      const type = connected ? EVENT_PEER_CONNECTED : EVENT_PEER_DISCONNECTED;
      peer.handlers.get(room)?.(type, endpoint.id, null);
      endpoint.handlers.get(room)?.(type, peer.id, null);
    }
    if (!connected) this.offline.add(endpoint);
  }
}

class Endpoint {
  readonly handlers = new Map<string, RoomEventHandler>();
  view: ListenView | null = null;
  sync?: ListenSync;
  readonly changed = vi.fn((view: ListenView | null, sync?: ListenSync) => { this.view = view; this.sync = sync; });
  readonly proposed = vi.fn<(action: ListenAction) => void>();
  identity!: DidIdentity;
  room!: ListenRoom;
  constructor(readonly bus: Bus, readonly id: string) {}
  async start(identity: DidIdentity) {
    this.identity = identity;
    const node = {
      sendMessage: (to: string, payload: string, _delivery: typeof DELIVERY_RELIABLE, room: string) => {
        const message = JSON.parse(payload.slice(payload.indexOf("\n") + 1));
        this.bus.payloads.push({ from: this.id, type: message.t, payload });
        this.bus.sent.push({ from: this.id, type: message.t, message });
        for (const peer of this.bus.rooms.get(room) ?? []) {
          if (peer !== this && this.bus.reaches(this, peer) && (!to || peer.id === to)) queueMicrotask(() => peer.handlers.get(room)?.(EVENT_RAW, this.id, payload));
        }
      },
      updatePosition: () => {},
      isRoomJoined: (room: string) => this.bus.rooms.get(room)?.has(this) ?? false,
    };
    const manager = {
      ensureReady: async () => {},
      subscribe: (room: string, handler: RoomEventHandler) => { this.handlers.set(room, handler); return () => { this.handlers.delete(room); }; },
      acquire: (room: string) => {
        const peers = this.bus.rooms.get(room) ?? new Set<Endpoint>();
        this.bus.rooms.set(room, peers);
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
    this.room = new ListenRoom(node, manager, async () => identity, this.id, this.changed, undefined, this.proposed);
    running.push(this.room);
    return this;
  }
}

async function connected() {
  const bus = new Bus();
  const hostIdentity = await createDidIdentity();
  const host = await new Endpoint(bus, "host-peer").start(hostIdentity);
  const member = await new Endpoint(bus, "member-peer").start(await createDidIdentity());
  const link = (await host.room.create())!;
  await waitFor(() => expect(host.view?.status).toBe("synced"));
  expect(await member.room.join(link)).toBe("ok");
  await waitFor(() => expect(member.view?.status).toBe("synced"));
  await waitFor(() => expect(host.view?.members).toHaveLength(1));
  const room = await deriveListenRoom(parseListenInvite(link)!.secret);
  return { bus, host, member, link, room, hostIdentity };
}

/** A message signed by `identity` and sent from `from`, as a modified client could send it. */
const signed = (identity: DidIdentity, room: string, from: string, message: object, to = "") =>
  signListenFrame(identity, { room, from, to }, JSON.stringify(message));

const play = (host: Endpoint, positionMs: number, playing = true) =>
  host.room.playback({ track, playing, positionMs, at: Date.now() });

it("derives the room from the invite secret and rejects invalid or own invites", async () => {
  const { host, link, room } = await connected();
  expect(room).toMatch(/^tcjb-l-[0-9a-f]{32}$/);
  expect(await host.room.join(link)).toBe("own");
  expect(await host.room.join("tcjb://listen/v1/not-an-invite")).toBe("invalid");
  expect(host.view?.role).toBe("host");
});

it("keeps the released invite link format", async () => {
  const { did } = await createDidIdentity();
  const secret = randomSecret();
  const link = "tcjb://listen/v1/" + btoa(JSON.stringify({ v: 1, did, secret })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  expect(parseListenInvite(link)).toEqual({ did, secret });
  expect(encodeListenInvite({ did, secret })).toBe(link);
});

it("passes the host's playback and clock offset to a member", async () => {
  const { host, member } = await connected();
  play(host, 5_000);
  await waitFor(() => expect(member.sync?.state.track?.id).toBe(track.id));
  expect(member.sync).toMatchObject({ offsetMs: 0, state: { playback: "playing", anchorMs: Date.now() - 5_000 } });
  const revision = member.sync!.state.rev;
  // Report jitter is not a seek.
  play(host, 5_400);
  play(host, 40_000);
  await waitFor(() => expect(member.sync?.state.anchorMs).toBe(Date.now() - 40_000));
  expect(member.sync!.state.rev).toBe(revision + 1);
  play(host, 41_000, false);
  await waitFor(() => expect(member.sync?.state).toMatchObject({ playback: "paused", positionMs: 41_000 }));
});

it("ignores malformed messages and states that do not come from the invited host", async () => {
  const { host, member, room } = await connected();
  play(host, 5_000);
  await waitFor(() => expect(member.sync?.state.track?.id).toBe(track.id));
  const before = member.sync!.state;
  const receive = member.handlers.get(room)!;
  const intruder = await createDidIdentity();
  let forged = createListenRoom({ did: intruder.did, peerId: "intruder" });
  for (let i = 0; i < 20; i++) forged = reduceListenRoom(forged, { type: "track", at: i, track, playing: i % 2 === 0 });
  receive(EVENT_RAW, "host-peer", "{not json");
  receive(EVENT_RAW, "host-peer", JSON.stringify({ t: "state", v: 1, state: { ...before, rev: 999 } }));
  receive(EVENT_RAW, "host-peer", await signed(intruder, room, "host-peer", { t: "state", v: 1, state: { ...before, rev: 999 } }));
  receive(EVENT_RAW, "intruder", await signed(intruder, room, "intruder", { t: "state", v: 1, state: forged }));
  receive(EVENT_RAW, "intruder", await signed(intruder, room, "intruder", { t: "leave", v: 1 }));
  // A later genuine change proves that the earlier messages were processed and dropped.
  play(host, 40_000);
  await waitFor(() => expect(member.sync?.state.anchorMs).toBe(Date.now() - 40_000));
  expect(member.sync!.state).toMatchObject({ hostPeerId: "host-peer", rev: before.rev + 1 });
  expect(member.view?.status).toBe("synced");
});

it("stops synchronizing after leaving", async () => {
  const { bus, host, member } = await connected();
  const left = member.room.leave();
  expect(member.view).toBeNull();
  await left;
  await waitFor(() => expect(host.view?.members).toEqual([]));
  const sent = bus.sent.filter(item => item.from === "member-peer").length;
  const changes = member.changed.mock.calls.length;
  play(host, 5_000);
  await vi.advanceTimersByTimeAsync(LISTEN_TICK_MS * 3);
  expect(bus.sent.filter(item => item.from === "member-peer")).toHaveLength(sent);
  expect(member.changed).toHaveBeenCalledTimes(changes);
});

it("tells members when the host closes the room", async () => {
  const { host, member } = await connected();
  host.room.leave();
  await waitFor(() => expect(member.view?.status).toBe("closed"));
  expect(member.sync).toBeUndefined();
});

/** Waits until every room has answered the messages it received. */
async function settle() {
  for (let i = 0; i < 20; i++) {
    for (const room of running) await (room as unknown as { session?: { queue: Promise<unknown> } }).session?.queue;
  }
}

async function ticks(count: number) {
  for (let i = 0; i < count; i++) {
    await vi.advanceTimersByTimeAsync(LISTEN_TICK_MS);
    await settle();
  }
}

/** A host and two guests. `first` has the lower DID, so it is the successor. */
async function three() {
  const bus = new Bus();
  const guests = (await Promise.all([createDidIdentity(), createDidIdentity()])).sort((a, b) => a.did < b.did ? -1 : 1);
  const host = await new Endpoint(bus, "host-peer").start(await createDidIdentity());
  // The successor joins last: the order of arrival does not matter.
  const second = await new Endpoint(bus, "second-peer").start(guests[1]);
  const first = await new Endpoint(bus, "first-peer").start(guests[0]);
  const link = (await host.room.create())!;
  await waitFor(() => expect(host.view?.status).toBe("synced"));
  for (const guest of [second, first]) {
    expect(await guest.room.join(link)).toBe("ok");
    await waitFor(() => expect(guest.view?.status).toBe("synced"));
    await settle();
  }
  play(host, 5_000);
  await settle();
  expect(first.sync?.state.members).toHaveLength(2);
  expect(second.sync?.state.members).toHaveLength(2);
  const room = await deriveListenRoom(parseListenInvite(link)!.secret);
  return { bus, host, first, second, link, room };
}

function expectHandedOver(first: Endpoint, second: Endpoint, anchorMs: number) {
  expect(first.view).toMatchObject({ role: "host", status: "synced", hostDid: first.identity.did });
  expect(first.view?.members).toContain(second.identity.did);
  expect(second.view).toMatchObject({ role: "member", status: "synced", hostDid: first.identity.did });
  expect(second.sync).toMatchObject({ offsetMs: 0, state: { track: { id: track.id }, playback: "playing", anchorMs } });
}

/** A correctly signed claim by `from`, as a modified client could send it. */
async function claim(from: Endpoint, state: ListenRoomState, sig: string, room: string) {
  return signed(from.identity, room, from.id, { t: "state", v: 1, state: {
    ...state, hostDid: from.identity.did, hostPeerId: from.id, members: [], rev: state.rev + 10,
    succession: [{ did: state.hostDid, sig }],
  } });
}

it("hands over to the guest with the lowest DID when the host leaves, and lets the old host return as a guest", async () => {
  const { host, first, second, link } = await three();
  const anchorMs = Date.now() - 5_000;
  const left = host.room.leave(true);
  expect(host.view).toBeNull();
  await left;
  await settle();
  expectHandedOver(first, second, anchorMs);
  expect(parseListenInvite(first.room.invite()!.link)).toEqual({ did: first.identity.did, secret: parseListenInvite(link)!.secret });

  expect(await host.room.join(link)).toBe("ok");
  await waitFor(() => expect(host.view).toMatchObject({ role: "member", status: "synced", hostDid: first.identity.did }));
  await settle();
  expectHandedOver(first, second, anchorMs);
});

it("lets the host end the room for every guest", async () => {
  const { host, first, second } = await three();
  await host.room.leave();
  await settle();
  expect([first.view?.status, second.view?.status]).toEqual(["closed", "closed"]);
});

it("hands over after the host was unreachable for the timeout, and demotes the host when it comes back", async () => {
  const { bus, host, first, second } = await three();
  const anchorMs = Date.now() - 5_000;
  bus.link(host, false);
  await ticks(HANDOVER_TIMEOUT_MS / LISTEN_TICK_MS - 1);
  for (const guest of [first, second]) expect(guest.view).toMatchObject({ role: "member", status: "waiting", hostDid: host.identity.did });
  await ticks(3);
  expectHandedOver(first, second, anchorMs);
  expect(host.view?.role).toBe("host");

  bus.link(host, true);
  await ticks(3);
  expect(host.view).toMatchObject({ role: "member", status: "synced", hostDid: first.identity.did });
  expectHandedOver(first, second, anchorMs);
});

it("keeps the host after a short interruption", async () => {
  const { bus, host, first, second } = await three();
  bus.link(host, false);
  await ticks(1);
  bus.link(host, true);
  await ticks(HANDOVER_TIMEOUT_MS / LISTEN_TICK_MS + 1);
  expect(host.view?.role).toBe("host");
  for (const guest of [first, second]) expect(guest.view).toMatchObject({ role: "member", status: "synced", hostDid: host.identity.did });
});

it("converges on the original host when a room of two was only interrupted", async () => {
  const { bus, host, member } = await connected();
  bus.link(host, false);
  await ticks(4);
  expect(member.view?.role).toBe("host");
  bus.link(host, true);
  await ticks(3);
  expect(host.view).toMatchObject({ role: "host", members: [member.identity.did] });
  expect(member.view).toMatchObject({ role: "member", status: "synced", hostDid: host.identity.did });
});

it("rejects a signed successor while the host is connected", async () => {
  const { host, first, second, room } = await three();
  const state = second.sync!.state;
  const grant = state.members.find(member => member.did === first.identity.did)!.grant!;
  const payload = await claim(first, state, grant, room);
  second.handlers.get(room)!(EVENT_RAW, first.id, payload);
  host.handlers.get(room)!(EVENT_RAW, first.id, payload);
  // A guest cannot say goodbye for the host either.
  second.handlers.get(room)!(EVENT_RAW, first.id, await signed(first.identity, room, first.id, { t: "leave", v: 1, handover: true }));
  await settle();
  expect(second.view).toMatchObject({ status: "synced", hostDid: host.identity.did });
  expect(host.view?.role).toBe("host");
});

it("accepts only a successor the host signed for, and does not continue as a minority", async () => {
  const { bus, host, first, second, room } = await three();
  const state = second.sync!.state;
  const grant = state.members.find(member => member.did === first.identity.did)!.grant!;
  bus.link(host, false);
  bus.link(first, false);
  await ticks(5);
  expect(second.view).toMatchObject({ role: "member", status: "waiting" });

  const intruder = await new Endpoint(bus, "intruder").start(await createDidIdentity());
  const forged = await signHandover(intruder.identity, room, 1, intruder.identity.did);
  const receive = second.handlers.get(room)!;
  for (const sig of [forged, grant]) receive(EVENT_RAW, intruder.id, await claim(intruder, state, sig, room));
  // The right claim from the wrong peer.
  const valid = await claim(first, state, grant, room);
  receive(EVENT_RAW, intruder.id, valid);
  await settle();
  expect(second.view?.hostDid).toBe(host.identity.did);

  receive(EVENT_RAW, first.id, valid);
  await settle();
  expect(second.view?.hostDid).toBe(first.identity.did);
});

it("rejects proposals by default and passes a member's proposals on once the host allows them", async () => {
  const { host, member, room } = await connected();
  play(host, 5_000);
  await settle();
  const receive = host.handlers.get(room)!;
  const proposal = async (identity: DidIdentity, peerId: string, action: unknown = { cmd: "next" }) =>
    signed(identity, room, peerId, { t: "propose", v: 1, action });
  expect(await member.room.propose({ cmd: "pause" })).toBe(false);
  receive(EVENT_RAW, member.id, await proposal(member.identity, member.id));
  await settle();
  expect(host.proposed).not.toHaveBeenCalled();

  host.room.allowGuestControl(true);
  await settle();
  expect(member.view?.guestControl).toBe(true);
  expect(await member.room.propose({ cmd: "seek", positionMs: 40_000 })).toBe(true);
  await settle();
  expect(host.proposed).toHaveBeenCalledExactlyOnceWith({ cmd: "seek", positionMs: 40_000 });

  host.proposed.mockClear();
  const intruder = await createDidIdentity();
  receive(EVENT_RAW, "intruder", await proposal(intruder, "intruder"));
  receive(EVENT_RAW, "intruder", await proposal(member.identity, member.id));
  receive(EVENT_RAW, member.id, await proposal(intruder, member.id));
  await settle();
  expect(await member.room.propose({ cmd: "track", track: { ...track, youtubeId: undefined, localAudioId: "private" } })).toBe(false);
  expect(host.proposed).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1_000);
  for (let i = 0; i < 10; i++) receive(EVENT_RAW, member.id, await proposal(member.identity, member.id));
  await settle();
  expect(host.proposed).toHaveBeenCalledTimes(4);

  host.room.allowGuestControl(false);
  await settle();
  expect(await member.room.propose({ cmd: "pause" })).toBe(false);
});

it("ignores unknown messages", async () => {
  const { host, member, room } = await connected();
  for (const message of [{ t: "future", v: 1 }, { t: "state", v: 2 }, { t: "propose", v: 1 }]) {
    host.handlers.get(room)!(EVENT_RAW, member.id, await signed(member.identity, room, member.id, message));
    member.handlers.get(room)!(EVENT_RAW, host.id, await signed(host.identity, room, host.id, message));
  }
  play(host, 5_000);
  await settle();
  expect(member.sync?.state.track?.id).toBe(track.id);
  expect(host.view?.members).toEqual([member.identity.did]);
});

it("serves a guest that cannot take over and closes the room for it", async () => {
  const bus = new Bus();
  const host = await new Endpoint(bus, "host-peer").start(await createDidIdentity());
  const link = (await host.room.create())!;
  await waitFor(() => expect(host.view?.status).toBe("synced"));
  const room = await deriveListenRoom(parseListenInvite(link)!.secret);
  const old = await createDidIdentity();
  host.handlers.get(room)!(EVENT_RAW, "old-peer", await signed(old, room, "old-peer", { t: "join", v: 1 }));
  await settle();
  expect(host.view?.members).toEqual([old.did]);
  expect(bus.sent.at(-1)?.message).toMatchObject({ t: "state", v: 1, state: { hostDid: host.identity.did, members: [{ did: old.did, peerId: "old-peer" }] } });
  expect(JSON.stringify(bus.sent)).not.toContain("grant");
  await host.room.leave(true);
  expect(bus.sent.at(-1)?.message).toEqual({ t: "leave", v: 1 });
});

it("keeps waiting for a host that does not support handover", async () => {
  const bus = new Bus();
  const old = await createDidIdentity();
  const secret = randomSecret();
  const room = await deriveListenRoom(secret);
  const member = await new Endpoint(bus, "member-peer").start(await createDidIdentity());
  expect(await member.room.join(encodeListenInvite({ did: old.did, secret }))).toBe("ok");
  await waitFor(() => expect(member.view?.status).toBe("waiting"));
  const receive = member.handlers.get(room)!;
  const state = reduceListenRoom(createListenRoom({ did: old.did, peerId: "old-host" }),
    { type: "join", member: { did: member.identity.did, peerId: member.id } });
  receive(EVENT_RAW, "old-host", await signed(old, room, "old-host", { t: "state", v: 1, state }));
  await settle();
  expect(member.view?.members).toEqual([member.identity.did]);
  receive(EVENT_PEER_DISCONNECTED, "old-host", null);
  await ticks(5);
  expect(member.view).toMatchObject({ role: "member", status: "waiting", hostDid: old.did });
});

it("does not act on a claimed sender ID without that peer's signature", async () => {
  const { host, member, room } = await connected();
  play(host, 5_000);
  host.room.allowGuestControl(true);
  await settle();
  const revision = member.sync!.state.rev;
  const intruder = await createDidIdentity();
  const toMember = member.handlers.get(room)!, toHost = host.handlers.get(room)!;
  // The transport reports the host's or the member's ID, but the intruder does not hold their keys.
  for (const message of [{ t: "leave", v: 1 }, { t: "leave", v: 1, handover: true }]) {
    toMember(EVENT_RAW, host.id, JSON.stringify(message));
    toMember(EVENT_RAW, host.id, await signed(intruder, room, host.id, message));
    toHost(EVENT_RAW, member.id, JSON.stringify(message));
    toHost(EVENT_RAW, member.id, await signed(intruder, room, member.id, message));
  }
  toHost(EVENT_RAW, member.id, await signed(intruder, room, member.id, { t: "propose", v: 1, action: { cmd: "next" } }));
  await settle();
  expect(member.view).toMatchObject({ role: "member", status: "synced", hostDid: host.identity.did });
  expect(host.view?.members).toEqual([member.identity.did]);
  expect(member.sync!.state.rev).toBe(revision);
  expect(host.proposed).not.toHaveBeenCalled();
});

it("accepts each signed message once, also after joining the same room again", async () => {
  const { bus, host, member, link, room } = await connected();
  play(host, 5_000);
  host.room.allowGuestControl(true);
  await settle();
  expect(await member.room.propose({ cmd: "next" })).toBe(true);
  await settle();
  const recorded = bus.payloads.find(item => item.type === "propose")!.payload;
  host.handlers.get(room)!(EVENT_RAW, member.id, recorded);
  await settle();
  expect(host.proposed).toHaveBeenCalledOnce();

  await member.room.leave();
  await waitFor(() => expect(host.view?.members).toEqual([]));
  const goodbye = bus.payloads.find(item => item.from === member.id && item.type === "leave")!.payload;
  expect(await member.room.join(link)).toBe("ok");
  await waitFor(() => expect(host.view?.members).toHaveLength(1));
  host.handlers.get(room)!(EVENT_RAW, member.id, goodbye);
  host.handlers.get(room)!(EVENT_RAW, member.id, recorded);
  await settle();
  expect(host.view?.members).toEqual([member.identity.did]);
  expect(host.proposed).toHaveBeenCalledOnce();
});
