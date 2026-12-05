import { base64url } from "@tik-choco/mistvault";
import type { DidIdentity, RoomLease } from "@tik-choco/mistseed";
import { isEd25519DidKey } from "@tik-choco/mistseed/identity";
import {
  DELIVERY_RELIABLE, EVENT_ALL_CONNECTIONS_LOST, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED,
  EVENT_RAW, EVENT_ROOM_JOIN_FAILED,
} from "@tik-choco/mistlib-web";
import {
  applyListenState, bestClockSample, clockSample, createListenRoom, decodeListenMessage, encodeListenMessage,
  MAX_LISTEN_POSITION_MS, reduceListenRoom, signListenProof, targetPositionMs, verifyListenProof,
} from "../core/listen-together";
import type { ClockSample, ListenHostEvent, ListenMessage, ListenRoomState } from "../core/listen-together";
import { decodeBase64url } from "../core/peer-proof";
import { sanitizeTrack } from "../core/protocol";
import { connectionRetryDelay, MAX_CONNECTION_RETRIES } from "../shared/connection-retry";
import type { ListenPlaybackReport, ListenSync, ListenView } from "../shared/listen";
import { localizedMessage as t } from "../shared/localized-message";
import { networkDiagnostics } from "../shared/network-diagnostics";
import { randomSecret, validSecret } from "./friend-protocol";
import { deadline, STABLE_CONNECTION_MS } from "./host";
import type { NodeTransport, RoomManager } from "./host";
import { isTopologyRefresh } from "./topology-refresh";

export const LISTEN_INVITE_PREFIX = "tcjb://listen/v1/";
export const LISTEN_TICK_MS = 5_000;
/** A host position this far from the shared state is a seek, not report jitter. */
const HOST_SEEK_MS = 750;
const MAX_CLOCK_SAMPLES = 8;
const JOIN_TIMEOUT_MS = 30_000;

export interface ListenInvite { did: string; secret: string }

export function encodeListenInvite({ did, secret }: ListenInvite): string {
  return LISTEN_INVITE_PREFIX + base64url(new TextEncoder().encode(JSON.stringify({ v: 1, did, secret })));
}

export function parseListenInvite(link: unknown): ListenInvite | undefined {
  if (typeof link !== "string" || link.length > 512 || !link.startsWith(LISTEN_INVITE_PREFIX)) return undefined;
  try {
    const bytes = decodeBase64url(link.slice(LISTEN_INVITE_PREFIX.length));
    if (!bytes) return undefined;
    const m = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as Record<string, unknown>;
    return m?.v === 1 && typeof m.did === "string" && m.did.length <= 128 && isEd25519DidKey(m.did) && validSecret(m.secret)
      ? { did: m.did, secret: m.secret } : undefined;
  } catch { return undefined; }
}

export async function deriveListenRoom(secret: string): Promise<string> {
  if (!validSecret(secret)) throw new Error(t("listenInvalidInvite"));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`tc-jukebox/listen-room/v1\n${secret}`)));
  return "tcjb-l-" + Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

interface Session {
  role: "host" | "member";
  room: string;
  hostDid: string;
  identity: DidIdentity;
  status: ListenView["status"];
  /** The host's own room, or the latest state accepted from the host. */
  state?: ListenRoomState;
  samples: ClockSample[];
  pings: Set<number>;
  queue: Promise<unknown>;
  lease?: RoomLease;
  ready: boolean;
  attempt: number;
  joinedAt?: number;
  retry?: ReturnType<typeof setTimeout>;
  tick?: ReturnType<typeof setInterval>;
  unsubscribe?: () => void;
}

/** One listen-together room at a time: either hosting it or following its host. */
export class ListenRoom {
  private session?: Session;
  private generation = 0;

  constructor(private readonly node: NodeTransport, private readonly rooms: RoomManager,
    private readonly identity: () => Promise<DidIdentity>, private readonly peerId: string,
    private readonly changed: (view: ListenView | null, sync?: ListenSync) => void, private readonly now = Date.now) {}

  /** Returns the invite link for the new room. */
  async create(): Promise<string | undefined> {
    this.leave();
    const generation = this.generation;
    const identity = await this.identity();
    const secret = randomSecret();
    const room = await deriveListenRoom(secret);
    if (generation !== this.generation) return undefined;
    this.open("host", room, identity.did, identity, createListenRoom({ did: identity.did, peerId: this.peerId }));
    return encodeListenInvite({ did: identity.did, secret });
  }

  async join(link: string): Promise<"ok" | "invalid" | "own"> {
    const invite = parseListenInvite(link);
    if (!invite) return "invalid";
    const identity = await this.identity();
    if (invite.did === identity.did) return "own";
    this.leave();
    const generation = this.generation;
    const room = await deriveListenRoom(invite.secret);
    if (generation === this.generation) this.open("member", room, invite.did, identity);
    return "ok";
  }

  leave(): void {
    this.generation++;
    const session = this.session;
    if (!session) return;
    this.send(session, "", { t: "leave", v: 1 });
    this.close(session);
    this.session = undefined;
    this.changed(null);
  }

  /** Host only: turns the local player's position into a shared state change. */
  playback(report: ListenPlaybackReport): void {
    const session = this.session;
    if (session?.role !== "host" || !session.state) return;
    const { at, playing } = report;
    const positionMs = Math.max(0, Math.min(MAX_LISTEN_POSITION_MS, report.positionMs));
    const track = report.track && !report.track.localAudioId ? sanitizeTrack(report.track) ?? null : null;
    const state = session.state;
    let event: ListenHostEvent | undefined;
    if ((state.track?.id ?? null) !== (track?.id ?? null)) {
      event = { type: "track", at, track, playing: !!track && playing, positionMs };
    } else if (!track) return;
    else if ((state.playback === "playing") !== playing) event = { type: playing ? "play" : "pause", at, positionMs };
    else if (Math.abs(targetPositionMs(state, 0, at) - positionMs) > HOST_SEEK_MS) event = { type: "seek", at, positionMs };
    if (event && this.apply(session, event)) void this.enqueue(session, () => this.sendState(session, ""));
  }

  private open(role: Session["role"], room: string, hostDid: string, identity: DidIdentity, state?: ListenRoomState): void {
    const session: Session = { role, room, hostDid, identity, state, status: "connecting", samples: [], pings: new Set(),
      queue: Promise.resolve(), ready: false, attempt: 0 };
    this.session = session;
    session.unsubscribe = this.rooms.subscribe(room, (type, from, payload) => this.event(session, type, from, payload));
    session.tick = setInterval(() => this.pulse(session), LISTEN_TICK_MS);
    this.emit(session);
    void this.connect(session);
  }

  private close(session: Session): void {
    clearInterval(session.tick);
    clearTimeout(session.retry);
    session.retry = undefined;
    this.release(session);
    session.unsubscribe?.();
    session.unsubscribe = undefined;
  }

  private release(session: Session): void {
    const lease = session.lease;
    session.lease = undefined;
    session.ready = false;
    try { lease?.release(); }
    catch (error) { networkDiagnostics.record("p2p", "warn", () => ({ event: "leave", room: "listen", error })); }
  }

  private async connect(session: Session): Promise<void> {
    let lease: RoomLease | undefined;
    try {
      await this.rooms.ensureReady();
      if (this.session !== session) return;
      lease = this.rooms.acquire(session.room);
      session.lease = lease;
      await deadline(Promise.resolve(lease.ready), JOIN_TIMEOUT_MS);
      if (this.session !== session || session.lease !== lease) return;
      session.ready = true;
      session.joinedAt = this.now();
      session.status = session.role === "host" ? "synced" : "waiting";
      this.emit(session);
      if (session.role === "member") void this.enqueue(session, () => this.sendJoin(session, ""));
    } catch (error) {
      if (this.session !== session || session.lease !== lease) return;
      networkDiagnostics.record("p2p", "warn", () => ({ event: "join-failed", room: "listen", error }));
      this.lost(session);
    }
  }

  private lost(session: Session): void {
    if (this.session !== session || session.retry !== undefined) return;
    if (session.joinedAt !== undefined && this.now() - session.joinedAt >= STABLE_CONNECTION_MS) session.attempt = 0;
    session.joinedAt = undefined;
    this.release(session);
    this.forgetPeers(session);
    if (session.attempt >= MAX_CONNECTION_RETRIES) {
      clearInterval(session.tick);
      session.status = "error";
    } else {
      session.status = "connecting";
      session.retry = setTimeout(() => {
        session.retry = undefined;
        void this.connect(session);
      }, connectionRetryDelay(session.attempt++, 1_000));
    }
    this.emit(session);
  }

  /** The host forgets its members; a member forgets the host state and clock. Both are re-established by "join". */
  private forgetPeers(session: Session): void {
    if (session.role === "host") {
      for (const member of session.state!.members) this.apply(session, { type: "leave", peerId: member.peerId }, false);
      return;
    }
    session.state = undefined;
    session.samples = [];
    session.pings.clear();
  }

  private pulse(session: Session): void {
    if (this.session !== session || !session.ready) return;
    if (this.node.isRoomJoined?.(session.room) === false) {
      this.lost(session);
      return;
    }
    if (session.role === "member") {
      void this.enqueue(session, () => this.sendJoin(session, ""));
      this.ping(session);
    }
    this.emit(session);
  }

  private event(session: Session, type: number, from: string, payload: unknown): void {
    if (this.session !== session) return;
    if (isTopologyRefresh(type, from, payload)) {
      if (this.node.isRoomJoined?.(session.room) === false) this.lost(session);
      return;
    }
    switch (type) {
      case EVENT_RAW:
        if (from && from !== this.peerId) this.receive(session, from, payload);
        break;
      case EVENT_PEER_CONNECTED:
        if (session.ready && session.role === "member") void this.enqueue(session, () => this.sendJoin(session, from));
        break;
      case EVENT_PEER_DISCONNECTED:
        void this.enqueue(session, async () => {
          if (session.role === "host") this.removeMember(session, from);
          else if (from === session.state?.hostPeerId) {
            this.forgetPeers(session);
            session.status = "waiting";
            this.emit(session);
          }
        });
        break;
      case EVENT_ROOM_JOIN_FAILED:
        this.lost(session);
        break;
      case EVENT_ALL_CONNECTIONS_LOST:
        // Being alone in a still-joined room is normal; rejoin only when the room itself is gone.
        if (this.node.isRoomJoined?.(session.room) !== true) this.lost(session);
        else {
          this.forgetPeers(session);
          if (session.role === "member") session.status = "waiting";
          this.emit(session);
        }
        break;
    }
  }

  private receive(session: Session, from: string, payload: unknown): void {
    const message = decodeListenMessage(payload);
    if (!message) return;
    const received = this.now();
    void this.enqueue(session, () => session.role === "host"
      ? this.receiveAsHost(session, from, message, received)
      : this.receiveAsMember(session, from, message, received));
  }

  private async receiveAsHost(session: Session, from: string, message: ListenMessage, received: number): Promise<void> {
    const member = () => session.state!.members.some(item => item.peerId === from);
    if (message.t === "join") {
      const did = await verifyListenProof(message.proof, session.room, from, session.identity.did);
      if (!did || this.session !== session) return;
      const changed = this.apply(session, { type: "join", member: { did, peerId: from } });
      if (member()) await this.sendState(session, changed ? "" : from);
    } else if (message.t === "leave") this.removeMember(session, from);
    else if (message.t === "ping" && member()) {
      this.send(session, from, { t: "pong", v: 1, t0: message.t0, t1: received, t2: this.now() });
    }
  }

  private async receiveAsMember(session: Session, from: string, message: ListenMessage, received: number): Promise<void> {
    if (message.t === "state") {
      const did = await verifyListenProof(message.proof, session.room, from, session.identity.did);
      // The invite names the host; nobody else in the room may drive playback.
      if (did !== session.hostDid || message.state.hostDid !== session.hostDid || this.session !== session) return;
      const first = !session.state;
      const next = applyListenState(session.state, message.state, from, did);
      if (!next || next === session.state) return;
      session.state = next;
      if (first) this.ping(session);
      this.emit(session);
    } else if (from !== session.state?.hostPeerId) return;
    else if (message.t === "pong") {
      if (!session.pings.delete(message.t0)) return;
      const sample = clockSample(message.t0, message.t1, message.t2, received);
      if (!sample) return;
      const first = !session.samples.length;
      session.samples = [...session.samples, sample].slice(-MAX_CLOCK_SAMPLES);
      session.status = "synced";
      if (first) this.emit(session);
    } else if (message.t === "leave") {
      this.close(session);
      this.forgetPeers(session);
      session.status = "closed";
      this.emit(session);
      this.session = undefined;
    }
  }

  private removeMember(session: Session, peerId: string): void {
    if (this.apply(session, { type: "leave", peerId })) void this.enqueue(session, () => this.sendState(session, ""));
  }

  private apply(session: Session, event: ListenHostEvent, announce = true): boolean {
    const next = reduceListenRoom(session.state!, event);
    if (next === session.state) return false;
    session.state = next;
    if (announce && (event.type === "join" || event.type === "leave")) this.emit(session);
    return true;
  }

  private ping(session: Session): void {
    if (!session.state) return;
    const t0 = this.now();
    session.pings.add(t0);
    if (session.pings.size > MAX_CLOCK_SAMPLES) session.pings.delete(session.pings.values().next().value!);
    this.send(session, session.state.hostPeerId, { t: "ping", v: 1, t0 });
  }

  private async sendJoin(session: Session, to: string): Promise<void> {
    this.send(session, to, { t: "join", v: 1, proof: await signListenProof(session.identity, session.room, this.peerId) });
  }

  private async sendState(session: Session, to: string): Promise<void> {
    const proof = await signListenProof(session.identity, session.room, this.peerId);
    this.send(session, to, { t: "state", v: 1, proof, state: session.state! });
  }

  private send(session: Session, to: string, message: ListenMessage): void {
    const payload = session.ready && this.session === session ? encodeListenMessage(message) : undefined;
    if (!payload) return;
    try {
      this.node.sendMessage(to, payload, DELIVERY_RELIABLE, session.room);
    } catch (error) {
      networkDiagnostics.record("p2p", "warn", () => ({ event: "send-failed", room: "listen", error }));
    }
  }

  private emit(session: Session): void {
    if (this.session !== session) return;
    const best = bestClockSample(session.samples);
    this.changed({ role: session.role, status: session.status, selfDid: session.identity.did, hostDid: session.hostDid,
      members: session.state?.members.map(member => member.did) ?? [] },
    session.role === "member" && session.status === "synced" && session.state && best
      ? { state: session.state, offsetMs: best.offsetMs } : undefined);
  }

  private enqueue(session: Session, operation: () => Promise<unknown>): Promise<unknown> {
    session.queue = session.queue.then(() => this.session === session ? operation() : undefined)
      .catch(error => networkDiagnostics.record("p2p", "warn", () => ({ event: "send-failed", room: "listen", error })));
    return session.queue;
  }
}
