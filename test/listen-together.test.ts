import { beforeAll, describe, expect, it } from "vitest";
import { createDidIdentity } from "@tik-choco/mistseed/identity";
import type { DidIdentity } from "@tik-choco/mistseed/identity";
import {
  applyListenState, bestClockSample, clockSample, createListenRoom, decideSync, decodeListenMessage,
  encodeListenMessage, MAX_LISTEN_HANDOVERS, MAX_LISTEN_MEMBERS, MAX_LISTEN_MESSAGE_BYTES, MAX_LISTEN_POSITION_MS,
  reduceListenRoom, SEEK_THRESHOLD_MS, signHandover, signListenFrame, targetPositionMs, verifyListenFrame, verifySuccession,
} from "../src/core/listen-together";
import type { ListenHostEvent, ListenMessage, ListenRoomState } from "../src/core/listen-together";
import { FrameNonces, parseFrame } from "../src/core/signed-frame";
import type { Track } from "../src/core/types";

const ROOM = "dummy-listen-room";
let host: DidIdentity;
let guest: DidIdentity;
beforeAll(async () => {
  [host, guest] = await Promise.all([createDidIdentity(), createDidIdentity()]);
});

const track: Track = { id: "yt:abcdefghijk", youtubeId: "abcdefghijk", title: "曲", artist: "", tags: [] };
const room = () => createListenRoom({ did: host.did, peerId: "host-peer" });
const apply = (state: ListenRoomState, ...events: ListenHostEvent[]) => events.reduce(reduceListenRoom, state);
const playing = () => apply(room(), { type: "track", at: 10_000, track, playing: true });
const stateMessage = (state: ListenRoomState): ListenMessage => ({ t: "state", v: 1, state });

describe("clock offset estimation", () => {
  // The host clock is `offset` ahead; `up` and `down` are one-way delays; the host takes 7ms to reply.
  const sample = (offset: number, up: number, down: number, t0 = 1_000) =>
    clockSample(t0, t0 + up + offset, t0 + up + offset + 7, t0 + up + 7 + down)!;

  it("recovers offset and RTT with symmetric delay, ahead or behind", () => {
    expect(sample(5_000, 40, 40)).toEqual({ offsetMs: 5_000, rttMs: 80 });
    expect(sample(-3_000, 15, 15)).toEqual({ offsetMs: -3_000, rttMs: 30 });
  });

  it("uses the lowest-RTT sample, which has the smallest asymmetry error", () => {
    const slow = sample(500, 400, 20);
    const fast = sample(500, 12, 8);
    expect(slow.offsetMs).toBe(690);
    expect(bestClockSample([slow, fast, sample(500, 90, 10)])).toEqual({ offsetMs: 502, rttMs: 20 });
    expect(bestClockSample([])).toBeUndefined();
  });

  it("rejects impossible or non-finite timestamps", () => {
    expect(clockSample(100, 200, 199, 300)).toBeUndefined();
    expect(clockSample(100, 200, 201, 99)).toBeUndefined();
    expect(clockSample(100, 200, 260, 150)).toBeUndefined();
    expect(clockSample(NaN, 1, 2, 3)).toBeUndefined();
    expect(clockSample(0, Infinity, Infinity, 3)).toBeUndefined();
  });
});

describe("target position and seek decision", () => {
  it("follows the host clock while playing and stays put while paused", () => {
    const state = playing();
    expect(targetPositionMs(state, 5_000, 12_000)).toBe(7_000);
    expect(targetPositionMs(state, -2_000, 15_000)).toBe(3_000);
    const paused = apply(state, { type: "pause", at: 14_000 });
    expect(targetPositionMs(paused, 5_000, 999_999)).toBe(4_000);
  });

  it("clamps the position to the valid range", () => {
    expect(targetPositionMs(playing(), 0, 9_000)).toBe(0);
    expect(targetPositionMs(playing(), 0, 1e12)).toBe(MAX_LISTEN_POSITION_MS);
  });

  it("seeks only when drift exceeds the threshold, in either direction", () => {
    expect(decideSync(10_000, 10_000 + SEEK_THRESHOLD_MS)).toEqual({ action: "keep" });
    expect(decideSync(10_000, 10_000 - SEEK_THRESHOLD_MS)).toEqual({ action: "keep" });
    expect(decideSync(10_000, 10_251)).toEqual({ action: "seek", positionMs: 10_000 });
    expect(decideSync(10_000, 9_749)).toEqual({ action: "seek", positionMs: 10_000 });
    expect(decideSync(10_000, 10_100, 50)).toEqual({ action: "seek", positionMs: 10_000 });
    expect(decideSync(10_000, NaN)).toEqual({ action: "keep" });
  });
});

describe("host reducer and revision order", () => {
  it("raises the revision for play, pause, seek and track changes", () => {
    let state = playing();
    expect(state).toMatchObject({ rev: 1, playback: "playing", anchorMs: 10_000, positionMs: 0 });
    state = apply(state, { type: "pause", at: 13_000 });
    expect(state).toMatchObject({ rev: 2, playback: "paused", positionMs: 3_000 });
    state = apply(state, { type: "seek", at: 20_000, positionMs: 8_000 });
    expect(state).toMatchObject({ rev: 3, playback: "paused", positionMs: 8_000 });
    state = apply(state, { type: "play", at: 30_000 });
    expect(state).toMatchObject({ rev: 4, playback: "playing", anchorMs: 22_000 });
    state = apply(state, { type: "seek", at: 31_000, positionMs: 100 });
    expect(state).toMatchObject({ rev: 5, playback: "playing", anchorMs: 30_900 });
    state = apply(state, { type: "track", at: 40_000, track: null, playing: true });
    expect(state).toMatchObject({ rev: 6, track: null, playback: "paused", positionMs: 0 });
  });

  it("returns the same state for no-ops and invalid events", () => {
    const empty = room();
    expect(apply(empty, { type: "play", at: 1 }, { type: "pause", at: 1 }, { type: "seek", at: 1, positionMs: 1 },
      { type: "track", at: 1, track: null, playing: false }, { type: "leave", peerId: "nobody" })).toBe(empty);
    const state = playing();
    expect(apply(state, { type: "play", at: 20_000 }, { type: "seek", at: 20_000, positionMs: -1 },
      { type: "pause", at: NaN },
      { type: "track", at: 1, track: { ...track, youtubeId: undefined, localAudioId: "local" }, playing: true })).toBe(state);
    const paused = apply(state, { type: "pause", at: 11_000 });
    expect(apply(paused, { type: "pause", at: 12_000 })).toBe(paused);
  });

  it("keeps private track fields out of the room state", () => {
    const state = apply(room(), { type: "track", at: 1, playing: false,
      track: { ...track, localAudioId: "private-audio", album: "private-album" } });
    expect(JSON.stringify(state)).not.toContain("private");
  });

  it("handles join, reconnect, leave and the member limit", () => {
    const member = { did: guest.did, peerId: "guest-1" };
    const joined = apply(room(), { type: "join", member });
    expect(joined).toMatchObject({ rev: 1, members: [member] });
    expect(apply(joined, { type: "join", member })).toBe(joined);
    expect(apply(joined, { type: "join", member: { did: host.did, peerId: "other" } })).toBe(joined);
    expect(apply(joined, { type: "join", member: { did: guest.did, peerId: "host-peer" } })).toBe(joined);
    expect(apply(joined, { type: "join", member: { did: "bad", peerId: "other" } })).toBe(joined);
    const again = apply(joined, { type: "join", member: { did: guest.did, peerId: "guest-2" } });
    expect(again).toMatchObject({ rev: 2, members: [{ did: guest.did, peerId: "guest-2" }] });
    expect(apply(again, { type: "leave", peerId: "guest-2" })).toMatchObject({ rev: 3, members: [] });
  });

  it("refuses members beyond the limit and keeps a full room within the message limit", async () => {
    const identities = await Promise.all(Array.from({ length: MAX_LISTEN_MEMBERS + 1 }, () => createDidIdentity()));
    const full = identities.reduce((state, identity, i) => reduceListenRoom(state,
      { type: "join", member: { did: identity.did, peerId: String(i).padStart(128, "p") } }), playing());
    expect(full.members).toHaveLength(MAX_LISTEN_MEMBERS);
    const encoded = encodeListenMessage(stateMessage(full));
    expect(decodeListenMessage(encoded)).toBeDefined();
  });

  it("accepts only newer states from the same host", () => {
    const old = playing();
    const next = apply(old, { type: "pause", at: 12_000 });
    const accept = (current: ListenRoomState | undefined, incoming: ListenRoomState) =>
      applyListenState(current, incoming, "host-peer", host.did);
    expect(accept(undefined, old)).toBe(old);
    expect(accept(old, next)).toBe(next);
    expect(accept(next, old)).toBe(next);
    expect(accept(next, { ...next })).toBe(next);
    expect(applyListenState(old, next, "intruder", host.did)).toBe(old);
    expect(applyListenState(old, next, "host-peer", guest.did)).toBe(old);
    const other = { ...next, hostDid: guest.did, hostPeerId: "guest-1", rev: 99 };
    expect(applyListenState(old, other, "guest-1", guest.did)).toBe(old);
  });
});

describe("messages", () => {
  it("round-trips every message type from strings, bytes and objects", () => {
    const messages: ListenMessage[] = [
      { t: "join", v: 1 }, { t: "leave", v: 1 }, stateMessage(playing()), stateMessage(room()),
      { t: "ping", v: 1, t0: 1 }, { t: "pong", v: 1, t0: 1, t1: 2, t2: 3 },
    ];
    for (const message of messages) {
      const encoded = encodeListenMessage(message)!;
      expect(decodeListenMessage(encoded)).toEqual(message);
      expect(decodeListenMessage(new TextEncoder().encode(encoded))).toEqual(message);
      expect(decodeListenMessage(message)).toEqual(message);
    }
  });

  it("drops unknown fields, including private track data", () => {
    const state = { ...playing(), track: { ...track, localAudioId: "private-audio" }, secret: "private" };
    const encoded = encodeListenMessage(stateMessage(state))!;
    expect(encoded).toBeDefined();
    expect(encoded).not.toContain("private");
  });

  it("rejects unknown, malformed and oversized input", () => {
    for (const payload of [undefined, null, 1, "", "{", "[]", "null", { t: "ping", v: 2, t0: 1 }, { t: "boom", v: 1 },
      { t: "ping", v: 1 }, { t: "ping", v: 1, t0: "1" }, { t: "pong", v: 1, t0: 1, t1: 3, t2: 2 },
      new Uint8Array([0xff, 0xfe])]) {
      expect(decodeListenMessage(payload)).toBeUndefined();
    }
    const padded = (extra: string) => JSON.stringify({ t: "leave", v: 1, extra });
    expect(decodeListenMessage(padded("a"))).toBeDefined();
    expect(decodeListenMessage(padded("a".repeat(MAX_LISTEN_MESSAGE_BYTES)))).toBeUndefined();
    expect(decodeListenMessage(padded("あ".repeat(MAX_LISTEN_MESSAGE_BYTES / 2)))).toBeUndefined();
    expect(decodeListenMessage(new Uint8Array(MAX_LISTEN_MESSAGE_BYTES + 1))).toBeUndefined();
  });

  it("rejects invalid room states", () => {
    const state = playing();
    const member = { did: guest.did, peerId: "guest-1" };
    const invalid: Record<string, unknown>[] = [
      { hostDid: "bad" }, { hostPeerId: "" }, { hostPeerId: "p".repeat(129) },
      { members: {} }, { members: [null] }, { members: [member, member] },
      { members: [{ did: host.did, peerId: "x" }] }, { members: Array(MAX_LISTEN_MEMBERS + 1).fill(member) },
      { track: undefined }, { track: { title: "no id" } }, { track: null }, { playback: "stopped" },
      { anchorMs: null }, { positionMs: -1 }, { positionMs: MAX_LISTEN_POSITION_MS + 1 },
      { rev: -1 }, { rev: 1.5 },
    ];
    for (const change of invalid) {
      expect(decodeListenMessage({ t: "state", v: 1, state: { ...state, ...change } }),
        JSON.stringify(change)).toBeUndefined();
    }
  });

  it("round-trips the optional handover and control fields and rejects invalid ones", async () => {
    const grant = await signHandover(host, ROOM, 1, guest.did);
    const state: ListenRoomState = { ...playing(), members: [{ did: guest.did, peerId: "guest-1", grant }],
      succession: [{ did: guest.did, sig: grant }], guestControl: true };
    const messages: ListenMessage[] = [stateMessage(state), { t: "join", v: 1, host: guest.did },
      { t: "leave", v: 1, handover: true }, { t: "propose", v: 1, action: { cmd: "seek", positionMs: 5 } }];
    for (const message of messages) expect(decodeListenMessage(encodeListenMessage(message)!)).toEqual(message);
    for (const change of [{ succession: {} }, { succession: [{ did: guest.did, sig: "x" }] }, { guestControl: false },
      { succession: Array(MAX_LISTEN_HANDOVERS + 1).fill({ did: guest.did, sig: grant }) },
      { members: [{ did: guest.did, peerId: "guest-1", grant: "x" }] }]) {
      expect(decodeListenMessage({ ...stateMessage(state), state: { ...state, ...change } }), JSON.stringify(change)).toBeUndefined();
    }
    expect(decodeListenMessage({ t: "join", v: 1, host: "bad" })).toBeUndefined();
    for (const action of [undefined, { cmd: "stop" }, { cmd: "seek", positionMs: -1 }, { cmd: "track", track: { title: "no id" } }]) {
      expect(decodeListenMessage({ t: "propose", v: 1, action })).toBeUndefined();
    }
    const proposal = encodeListenMessage({ t: "propose", v: 1,
      action: { cmd: "track", track: { ...track, localAudioId: "private-audio" } } });
    expect(proposal).toBeDefined();
    expect(proposal).not.toContain("private");
  });

  it("keeps every field the previous version requires, in the same form", () => {
    const { succession: _succession, guestControl: _control, ...known } =
      JSON.parse(encodeListenMessage(stateMessage({ ...playing(), succession: [], guestControl: true }))!).state;
    const old = JSON.parse(encodeListenMessage(stateMessage(playing()))!).state;
    expect(known).toEqual(old);
    expect(Object.keys(old).sort()).toEqual(
      ["anchorMs", "hostDid", "hostPeerId", "members", "playback", "positionMs", "rev", "track"]);
  });

  it("verifies every step of a succession from the invited host", async () => {
    const third = await createDidIdentity();
    const toGuest = { did: host.did, sig: await signHandover(host, ROOM, 1, guest.did) };
    const toThird = { did: guest.did, sig: await signHandover(guest, ROOM, 2, third.did) };
    const led = (did: string, succession: ListenRoomState["succession"]) => ({ ...playing(), hostDid: did, succession });
    const state = led(third.did, [toGuest, toThird]);
    for (const pinned of [host, guest, third]) expect(await verifySuccession(state, ROOM, pinned.did)).toBe(true);
    expect(await verifySuccession(state, "other-room", host.did)).toBe(false);
    expect(await verifySuccession(led(third.did, [toGuest]), ROOM, host.did)).toBe(false);
    expect(await verifySuccession(led(third.did, [{ ...toThird, did: host.did }]), ROOM, host.did)).toBe(false);
    expect(await verifySuccession(led(guest.did, undefined), ROOM, host.did)).toBe(false);
  });

  it("accepts a state only from the host that it names", async () => {
    const receiver = (from: string) => ({ room: ROOM, from, selfPeerId: "guest-1", selfDid: guest.did,
      nonces: new FrameNonces(), now: Date.now() });
    const verify = async (identity: DidIdentity, from: string, message: ListenMessage) => verifyListenFrame(
      parseFrame(await signListenFrame(identity, { room: ROOM, from, to: "" }, encodeListenMessage(message)!), 16_384)!, message, receiver(from));
    const other = await createDidIdentity();
    expect(await verify(host, "host-peer", stateMessage(playing()))).toEqual({ did: host.did });
    expect(await verify(host, "another-peer", stateMessage(playing()))).toEqual({ reason: "authentication" });
    expect(await verify(other, "host-peer", stateMessage(playing()))).toEqual({ reason: "authentication" });
    expect(await verify(other, "other-peer", { t: "join", v: 1 })).toEqual({ did: other.did });
  });
});
