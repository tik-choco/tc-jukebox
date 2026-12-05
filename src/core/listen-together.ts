/**
 * Listen together: several peers hear the same track at the same time.
 * This module is pure logic (no network, timers, storage or UI). The wiring uses this API:
 *
 *  Host
 *   createListenRoom(host)                  initial state (paused, no track, rev 0)
 *   reduceListenRoom(state, event)          play / pause / seek / track / join / leave.
 *                                           Returns the same object when nothing changed;
 *                                           otherwise rev + 1, so broadcast the new state.
 *                                           `at` is the host clock (ms).
 *   Answer "ping" with "pong": t0 echoed, t1 = receive time, t2 = send time (host clock).
 *   Send the current state to every joiner, even when join did not change it.
 *
 *  Follower
 *   clockSample(t0, t1, t2, t3)             one offset (host - local) / RTT measurement
 *   bestClockSample(samples)                the sample with the smallest RTT
 *   applyListenState(current, incoming, from, senderDid)
 *                                           accepts only newer revisions from the same host.
 *                                           Pass current = undefined after leaving or when the
 *                                           host reconnects. With no current state, the caller
 *                                           must check that senderDid is the host it meant to join.
 *   targetPositionMs(state, offsetMs, localNowMs)
 *   decideSync(targetMs, actualMs)          "seek" only when drift exceeds SEEK_THRESHOLD_MS
 *   Accept "pong" only from the host and only for a t0 this peer actually sent.
 *
 *  Wire
 *   decodeListenMessage(payload)            undefined for unknown, invalid or oversized input
 *   encodeListenMessage(message)            strips private track fields; undefined if invalid
 *   signListenProof / verifyListenProof     bind a DID to (room, peerId). Verify the proof of
 *                                           every "join" and "state" before using its DID.
 *   "leave" from a member removes them; "leave" from the host closes the room.
 *
 * All times are milliseconds. The host must use one clock for `at`, t1 and t2.
 * Only tracks with a YouTube or Spotify ID can be shared.
 */
import { isEd25519DidKey } from "@tik-choco/mistseed/identity";
import type { DidIdentity } from "@tik-choco/mistseed/identity";
import { signPeerProof, verifyPeerProof } from "@tik-choco/mistseed/peer";
import type { PeerDidProof } from "@tik-choco/mistseed/peer";
import { parseProof } from "./peer-proof";
import { sanitizeTrack, toWireTrack } from "./protocol";
import type { Track } from "./types";

export const LISTEN_CONTEXT = "tc-jukebox/listen/v1";
export const MAX_LISTEN_MESSAGE_BYTES = 16_384;
/** Participants besides the host. */
export const MAX_LISTEN_MEMBERS = 16;
export const MAX_LISTEN_POSITION_MS = 36_000_000;
export const SEEK_THRESHOLD_MS = 250;
const MAX_PEER_ID = 128;
const encoder = new TextEncoder();

export interface ListenPeer { did: string; peerId: string }
export type ListenPlayback = "playing" | "paused";

export interface ListenRoomState {
  hostDid: string;
  hostPeerId: string;
  /** Participants, not including the host. */
  members: ListenPeer[];
  track: Track | null;
  playback: ListenPlayback;
  /** Host clock time that corresponds to playback position 0. */
  anchorMs: number;
  /** Position at the last playback change. Authoritative while paused. */
  positionMs: number;
  rev: number;
}

export type ListenHostEvent =
  | { type: "play"; at: number; positionMs?: number }
  | { type: "pause"; at: number; positionMs?: number }
  | { type: "seek"; at: number; positionMs: number }
  | { type: "track"; at: number; track: Track | null; playing: boolean; positionMs?: number }
  | { type: "join"; member: ListenPeer }
  | { type: "leave"; peerId: string };

export type ListenMessage =
  | { t: "join"; v: 1; proof: PeerDidProof }
  | { t: "leave"; v: 1 }
  | { t: "state"; v: 1; proof: PeerDidProof; state: ListenRoomState }
  | { t: "ping"; v: 1; t0: number }
  | { t: "pong"; v: 1; t0: number; t1: number; t2: number };

export interface ClockSample {
  /** Host clock minus local clock. */
  offsetMs: number;
  rttMs: number;
}

export type SyncDecision = { action: "keep" } | { action: "seek"; positionMs: number };

function time(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
}

function position(value: unknown): value is number {
  return time(value) && value >= 0 && value <= MAX_LISTEN_POSITION_MS;
}

/** t0: local send, t1: host receive, t2: host send, t3: local receive. */
export function clockSample(t0: number, t1: number, t2: number, t3: number): ClockSample | undefined {
  if (![t0, t1, t2, t3].every(time) || t3 < t0 || t2 < t1) return undefined;
  const rttMs = (t3 - t0) - (t2 - t1);
  return rttMs >= 0 ? { offsetMs: ((t1 - t0) + (t2 - t3)) / 2, rttMs } : undefined;
}

/** The smallest round trip bounds the offset error most tightly. */
export function bestClockSample(samples: readonly ClockSample[]): ClockSample | undefined {
  let best: ClockSample | undefined;
  for (const sample of samples) if (!best || sample.rttMs < best.rttMs) best = sample;
  return best;
}

export function targetPositionMs(state: ListenRoomState, offsetMs: number, localNowMs: number): number {
  if (state.playback === "paused") return state.positionMs;
  return Math.max(0, Math.min(MAX_LISTEN_POSITION_MS, localNowMs + offsetMs - state.anchorMs));
}

export function decideSync(targetMs: number, actualMs: number, thresholdMs = SEEK_THRESHOLD_MS): SyncDecision {
  // A player or clock that is not ready yet (non-finite value) is left alone.
  return Number.isFinite(targetMs) && Number.isFinite(actualMs) && Math.abs(targetMs - actualMs) > thresholdMs
    ? { action: "seek", positionMs: targetMs } : { action: "keep" };
}

function parsePeer(value: unknown): ListenPeer | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { did, peerId } = value as Record<string, unknown>;
  return typeof did === "string" && did.length <= 128 && isEd25519DidKey(did) &&
    typeof peerId === "string" && peerId.length > 0 && peerId.length <= MAX_PEER_ID ? { did, peerId } : undefined;
}

function shareableTrack(value: unknown): Track | undefined {
  const track = sanitizeTrack(value);
  return track && toWireTrack(track);
}

export function createListenRoom(host: ListenPeer): ListenRoomState {
  return { hostDid: host.did, hostPeerId: host.peerId, members: [], track: null, playback: "paused",
    anchorMs: 0, positionMs: 0, rev: 0 };
}

function revise(state: ListenRoomState, change: Partial<ListenRoomState>): ListenRoomState {
  return { ...state, ...change, rev: state.rev + 1 };
}

function playbackAt(state: ListenRoomState, playback: ListenPlayback, at: number, positionMs: number,
  track = state.track): ListenRoomState {
  return revise(state, { track, playback, positionMs, anchorMs: at - positionMs });
}

/** Invalid events and events that change nothing return the given state. */
export function reduceListenRoom(state: ListenRoomState, event: ListenHostEvent): ListenRoomState {
  if (event.type === "join") {
    const member = parsePeer(event.member);
    if (!member || member.did === state.hostDid || member.peerId === state.hostPeerId ||
      state.members.some((m) => m.did === member.did && m.peerId === member.peerId)) return state;
    // A reconnect replaces the earlier entry for the same DID or peer ID.
    const others = state.members.filter((m) => m.did !== member.did && m.peerId !== member.peerId);
    return others.length < MAX_LISTEN_MEMBERS ? revise(state, { members: [...others, member] }) : state;
  }
  if (event.type === "leave") {
    const members = state.members.filter((m) => m.peerId !== event.peerId);
    return members.length < state.members.length ? revise(state, { members }) : state;
  }
  if (!time(event.at) || (event.positionMs !== undefined && !position(event.positionMs))) return state;
  if (event.type === "track") {
    if (event.track === null) return state.track ? playbackAt(state, "paused", event.at, 0, null) : state;
    const track = shareableTrack(event.track);
    return track
      ? playbackAt(state, event.playing ? "playing" : "paused", event.at, event.positionMs ?? 0, track) : state;
  }
  if (!state.track) return state;
  const current = targetPositionMs(state, 0, event.at);
  switch (event.type) {
    case "play":
      return state.playback === "playing" && event.positionMs === undefined
        ? state : playbackAt(state, "playing", event.at, event.positionMs ?? current);
    case "pause":
      return state.playback === "paused" && (event.positionMs ?? current) === current
        ? state : playbackAt(state, "paused", event.at, event.positionMs ?? current);
    case "seek":
      return position(event.positionMs) ? playbackAt(state, state.playback, event.at, event.positionMs) : state;
    default:
      return state;
  }
}

/** Returns `current` unchanged when the incoming state is stale or not from the host. */
export function applyListenState(current: ListenRoomState | undefined, incoming: ListenRoomState,
  from: string, senderDid: string): ListenRoomState | undefined {
  if (from !== incoming.hostPeerId || senderDid !== incoming.hostDid) return current;
  if (current && (current.hostDid !== incoming.hostDid || current.hostPeerId !== incoming.hostPeerId ||
    incoming.rev <= current.rev)) return current;
  return incoming;
}

function parseState(value: unknown): ListenRoomState | undefined {
  if (!value || typeof value !== "object") return undefined;
  const m = value as Record<string, unknown>;
  const host = parsePeer({ did: m.hostDid, peerId: m.hostPeerId });
  if (!host || !Array.isArray(m.members) || m.members.length > MAX_LISTEN_MEMBERS) return undefined;
  const members: ListenPeer[] = [];
  const dids = new Set([host.did]);
  const peerIds = new Set([host.peerId]);
  for (const raw of m.members) {
    const member = parsePeer(raw);
    if (!member || dids.has(member.did) || peerIds.has(member.peerId)) return undefined;
    dids.add(member.did);
    peerIds.add(member.peerId);
    members.push(member);
  }
  const track = m.track === null ? null : shareableTrack(m.track);
  if (track === undefined || (m.playback !== "playing" && m.playback !== "paused") ||
    (track === null && m.playback === "playing") || !time(m.anchorMs) || !position(m.positionMs) ||
    typeof m.rev !== "number" || !Number.isSafeInteger(m.rev) || m.rev < 0) return undefined;
  return { hostDid: host.did, hostPeerId: host.peerId, members, track, playback: m.playback,
    anchorMs: m.anchorMs, positionMs: m.positionMs, rev: m.rev };
}

/** Every listen-room message passes this byte limit and type boundary before dispatch. */
export function decodeListenMessage(payload: unknown): ListenMessage | undefined {
  try {
    let raw: string;
    if (typeof payload === "string") raw = payload;
    else if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) {
      if (payload.byteLength > MAX_LISTEN_MESSAGE_BYTES) return undefined;
      raw = new TextDecoder("utf-8", { fatal: true }).decode(payload);
    } else raw = JSON.stringify(payload);
    if (!raw || raw.length > MAX_LISTEN_MESSAGE_BYTES || encoder.encode(raw).length > MAX_LISTEN_MESSAGE_BYTES) return undefined;
    const obj: unknown = JSON.parse(raw);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return undefined;
    const m = obj as Record<string, unknown>;
    if (m.v !== 1) return undefined;
    switch (m.t) {
      case "join": {
        const proof = parseProof(m.proof);
        return proof ? { t: m.t, v: 1, proof } : undefined;
      }
      case "leave": return { t: m.t, v: 1 };
      case "state": {
        const proof = parseProof(m.proof);
        const state = parseState(m.state);
        return proof && state && proof.did === state.hostDid ? { t: m.t, v: 1, proof, state } : undefined;
      }
      case "ping": return time(m.t0) ? { t: m.t, v: 1, t0: m.t0 } : undefined;
      case "pong": return time(m.t0) && time(m.t1) && time(m.t2) && m.t2 >= m.t1
        ? { t: m.t, v: 1, t0: m.t0, t1: m.t1, t2: m.t2 } : undefined;
      default: return undefined;
    }
  } catch { return undefined; }
}

export function encodeListenMessage(message: ListenMessage): string | undefined {
  const clean = decodeListenMessage(message);
  return clean && JSON.stringify(clean);
}

export function signListenProof(identity: DidIdentity, room: string, peerId: string): Promise<PeerDidProof> {
  return signPeerProof(identity, { room, peerId, context: LISTEN_CONTEXT });
}

export async function verifyListenProof(proof: unknown, room: string, from: string, selfDid?: string): Promise<string | undefined> {
  const verified = await verifyPeerProof(proof, { room, peerId: from, contexts: [LISTEN_CONTEXT] });
  return verified && verified.did !== selfDid ? verified.did : undefined;
}
