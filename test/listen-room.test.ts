import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDidIdentity } from "@tik-choco/mistseed/identity";
import type { RoomEventHandler } from "@tik-choco/mistseed";
import { DELIVERY_RELIABLE, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from "@tik-choco/mistlib-web";
import { createListenRoom, reduceListenRoom, signListenProof } from "../src/core/listen-together";
import { deriveListenRoom, LISTEN_TICK_MS, ListenRoom, parseListenInvite } from "../src/offscreen/listen-room";
import type { ListenSync, ListenView } from "../src/shared/listen";
import type { Track } from "../src/core/types";
import { waitFor } from "./friend-test-clock";

const track: Track = { id: "yt:abcdefghijk", youtubeId: "abcdefghijk", title: "曲", artist: "歌手", tags: [] };
const running: ListenRoom[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => { running.splice(0).forEach(room => room.leave()); vi.useRealTimers(); });

class Bus {
  readonly rooms = new Map<string, Set<Endpoint>>();
  readonly sent: { from: string; type: string }[] = [];
}

class Endpoint {
  readonly handlers = new Map<string, RoomEventHandler>();
  view: ListenView | null = null;
  sync?: ListenSync;
  readonly changed = vi.fn((view: ListenView | null, sync?: ListenSync) => { this.view = view; this.sync = sync; });
  room!: ListenRoom;
  constructor(readonly bus: Bus, readonly id: string) {}
  async start(identity: Awaited<ReturnType<typeof createDidIdentity>>) {
    const node = {
      sendMessage: (to: string, payload: string, _delivery: typeof DELIVERY_RELIABLE, room: string) => {
        this.bus.sent.push({ from: this.id, type: JSON.parse(payload).t });
        for (const peer of this.bus.rooms.get(room) ?? []) {
          if (peer !== this && (!to || peer.id === to)) queueMicrotask(() => peer.handlers.get(room)?.(EVENT_RAW, this.id, payload));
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
    this.room = new ListenRoom(node, manager, async () => identity, this.id, this.changed);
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

const play = (host: Endpoint, positionMs: number, playing = true) =>
  host.room.playback({ track, playing, positionMs, at: Date.now() });

it("derives the room from the invite secret and rejects invalid or own invites", async () => {
  const { host, link, room } = await connected();
  expect(room).toMatch(/^tcjb-l-[0-9a-f]{32}$/);
  expect(await host.room.join(link)).toBe("own");
  expect(await host.room.join("tcjb://listen/v1/not-an-invite")).toBe("invalid");
  expect(host.view?.role).toBe("host");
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
  const proof = await signListenProof(intruder, room, "intruder");
  receive(EVENT_RAW, "host-peer", "{not json");
  receive(EVENT_RAW, "host-peer", JSON.stringify({ t: "state", v: 1, proof, state: { ...before, rev: 999 } }));
  receive(EVENT_RAW, "intruder", JSON.stringify({ t: "state", v: 1, proof, state: forged }));
  receive(EVENT_RAW, "intruder", JSON.stringify({ t: "leave", v: 1 }));
  // A later genuine change proves that the earlier messages were processed and dropped.
  play(host, 40_000);
  await waitFor(() => expect(member.sync?.state.anchorMs).toBe(Date.now() - 40_000));
  expect(member.sync!.state).toMatchObject({ hostPeerId: "host-peer", rev: before.rev + 1 });
  expect(member.view?.status).toBe("synced");
});

it("stops synchronizing after leaving", async () => {
  const { bus, host, member } = await connected();
  member.room.leave();
  expect(member.view).toBeNull();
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
