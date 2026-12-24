import { base64url } from "@tik-choco/mistvault";
import type { RoomLease } from "@tik-choco/mistseed";
import type { DidSigner } from "@tik-choco/mistseed/identity";
import { isEd25519DidKey } from "@tik-choco/mistseed/identity";
import {
  DELIVERY_RELIABLE, EVENT_ALL_CONNECTIONS_LOST, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED,
  EVENT_RAW, EVENT_ROOM_JOIN_FAILED,
} from "@tik-choco/mistlib-web";
import {
  applyListenState, bestClockSample, clockSample, createListenRoom, decodeListenMessage, encodeListenMessage,
  MAX_LISTEN_HANDOVERS, MAX_LISTEN_MESSAGE_BYTES, MAX_LISTEN_POSITION_MS, reduceListenRoom, signHandover, signListenFrame,
  targetPositionMs, verifyListenFrame, verifySuccession,
} from "../core/listen-together";
import type { ClockSample, ListenAction, ListenHostEvent, ListenMessage, ListenRoomState } from "../core/listen-together";
import { decodeBase64url } from "../core/base64url";
import { sanitizeTrack } from "../core/protocol";
import { FrameNonces, parseFrame } from "../core/signed-frame";
import { connectionRetryDelay, MAX_CONNECTION_RETRIES } from "../shared/connection-retry";
import type { ListenPlaybackReport, ListenSync, ListenView } from "../shared/listen";
import { AppError } from "../shared/app-error";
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
/** How long the host may be unreachable before a member takes over. */
export const HANDOVER_TIMEOUT_MS = 15_000;
const RATE_WINDOW_MS = 1_000;
const MAX_MESSAGES_PER_WINDOW = 32;
const MAX_PROPOSALS_PER_WINDOW = 4;
const MAX_TRACKED_PEERS = 64;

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
  if (!validSecret(secret)) throw new AppError("listenInvalidInvite");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`tc-jukebox/listen-room/v1\n${secret}`)));
  return "tcjb-l-" + Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

interface Session {
  role: "host" | "member";
  room: string;
  secret: string;
  /** The host named in the invite. Any other host needs a signed succession that starts there. */
  pinnedDid: string;
  hostDid: string;
  identity: DidSigner;
  status: ListenView["status"];
  /** The host's own room, or the latest state accepted from the host. */
  state?: ListenRoomState;
  /** Member: the same state and clock offset, kept while the host is unreachable. */
  last?: ListenRoomState;
  offsetMs: number;
  /** Member: when the host became unreachable. Undefined while it is connected. */
  lostAt?: number;
  /** Member: the host left and passed the room on. */
  released: boolean;
  /** Verified participants by peer ID, and the host each one follows. */
  present: Map<string, { did: string; host?: string; at: number }>;
  /** Host: since when nobody follows this host. */
  aloneSince?: number;
  /** Host: until when it may still give way although only old versions came back to it. */
  yieldUntil: number;
  /** Host: somebody has followed this host. */
  confirmed: boolean;
  rates: Map<string, { at: number; messages: number; proposals: number }>;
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

/**
 * One listen-together room at a time: either hosting it or following its host.
 *
 * The host signs a grant for each member. When the host leaves or stays unreachable, the reachable member with
 * the lowest DID uses its grant to become host. While the host is connected, members ignore every other claim.
 */
export class ListenRoom {
  private session?: Session;
  private generation = 0;
  /** Outlives a session: a message must not count again after leaving and joining the same room. */
  private readonly nonces = new FrameNonces();
  /** Settles when the last room has been left. */
  private departure: Promise<void> = Promise.resolve();

  constructor(private readonly node: NodeTransport, private readonly rooms: RoomManager,
    private readonly identity: () => Promise<DidSigner>, private readonly peerId: string,
    private readonly changed: (view: ListenView | null, sync?: ListenSync) => void, private readonly now = Date.now,
    private readonly proposed: (action: ListenAction) => void = () => {}) {}

  /** Returns the invite link for the new room. */
  async create(): Promise<string | undefined> {
    void this.leave(true);
    const generation = this.generation;
    await this.departure;
    const identity = await this.identity();
    const secret = randomSecret();
    const room = await deriveListenRoom(secret);
    if (generation !== this.generation) return undefined;
    this.open("host", room, { did: identity.did, secret }, identity,
      { ...createListenRoom({ did: identity.did, peerId: this.peerId }), succession: [] });
    return this.invite()?.link;
  }

  async join(link: string): Promise<"ok" | "invalid" | "own"> {
    const invite = parseListenInvite(link);
    if (!invite) return "invalid";
    const identity = await this.identity();
    if (this.session?.role === "host" && this.session.secret === invite.secret) return "own";
    void this.leave(true);
    const generation = this.generation;
    // The goodbye must not overtake the new join.
    await this.departure;
    const room = await deriveListenRoom(invite.secret);
    if (generation === this.generation) this.open("member", room, invite, identity);
    return "ok";
  }

  /** The invite to this room while hosting it. It names the current host, also after a handover. */
  invite(): (ListenInvite & { link: string }) | undefined {
    const session = this.session;
    if (session?.role !== "host") return undefined;
    const invite = { did: session.identity.did, secret: session.secret };
    return { ...invite, link: encodeListenInvite(invite) };
  }

  /** A host that leaves without `handover` ends the room for everyone. Resolves after the goodbye was sent. */
  leave(handover = false): Promise<void> {
    this.generation++;
    const session = this.session;
    if (!session) return this.departure;
    const passOn = handover && session.role === "host" && session.state!.members.some(member => member.grant);
    this.detach(session);
    this.session = undefined;
    this.departure = this.transmit(session, "", { t: "leave", v: 1, ...(passOn ? { handover: true as const } : {}) })
      .then(() => this.release(session));
    this.changed(null);
    return this.departure;
  }

  /** Host only: lets members propose playback changes. */
  allowGuestControl(allowed: boolean): void {
    const session = this.session;
    if (session?.role === "host" && this.apply(session, { type: "control", allowed })) {
      void this.enqueue(session, () => this.sendState(session, ""));
    }
  }

  /** Member only: asks the host for a playback change. False when it cannot be sent. */
  async propose(action: ListenAction): Promise<boolean> {
    const session = this.session;
    if (session?.role !== "member" || !session.state?.guestControl) return false;
    return this.send(session, session.state.hostPeerId, { t: "propose", v: 1, action });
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

  private open(role: Session["role"], room: string, { did, secret }: ListenInvite, identity: DidSigner, state?: ListenRoomState): void {
    const session: Session = { role, room, secret, pinnedDid: did, hostDid: did, identity, state, status: "connecting",
      // A former host that returns with its own link knows that it is not hosting any more.
      offsetMs: 0, lostAt: this.now(), released: role === "member" && did === identity.did,
      present: new Map(), aloneSince: this.now(), yieldUntil: 0, confirmed: false, rates: new Map(),
      samples: [], pings: new Set(), queue: Promise.resolve(), ready: false, attempt: 0 };
    this.session = session;
    session.unsubscribe = this.rooms.subscribe(room, (type, from, payload) => this.event(session, type, from, payload));
    session.tick = setInterval(() => this.pulse(session), LISTEN_TICK_MS);
    this.emit(session);
    void this.connect(session);
  }

  private close(session: Session): void {
    this.release(session);
    this.detach(session);
  }

  /** Stops timers and incoming messages, but stays in the room. */
  private detach(session: Session): void {
    clearInterval(session.tick);
    clearTimeout(session.retry);
    session.retry = undefined;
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
      // Time spent offline here says nothing about the host.
      if (session.role === "member" && !session.state) session.lostAt = this.now();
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
    session.present.clear();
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
    session.lostAt ??= this.now();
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
      void this.enqueue(session, () => this.ping(session));
      void this.enqueue(session, () => this.elect(session));
    } else if (!session.state!.members.length) {
      // After a network split, hosts find each other this way.
      void this.enqueue(session, () => this.sendState(session, ""));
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
          session.present.delete(from);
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
          session.present.clear();
          if (session.role === "member") session.status = "waiting";
          this.emit(session);
        }
        break;
    }
  }

  /** Limits each sender; unknown and invalid messages count too. */
  private withinRate(session: Session, from: string, kind: "messages" | "proposals"): boolean {
    const now = this.now();
    let rate = session.rates.get(from);
    if (!rate || now - rate.at >= RATE_WINDOW_MS) {
      if (!rate && session.rates.size >= MAX_TRACKED_PEERS) {
        for (const [peerId, item] of session.rates) if (now - item.at >= RATE_WINDOW_MS) session.rates.delete(peerId);
        if (session.rates.size >= MAX_TRACKED_PEERS) return false;
      }
      rate = { at: now, messages: 0, proposals: 0 };
      session.rates.set(from, rate);
    }
    return ++rate[kind] <= (kind === "messages" ? MAX_MESSAGES_PER_WINDOW : MAX_PROPOSALS_PER_WINDOW);
  }

  private receive(session: Session, from: string, payload: unknown): void {
    const frame = this.withinRate(session, from, "messages") ? parseFrame(payload, MAX_LISTEN_MESSAGE_BYTES) : undefined;
    const message = frame && decodeListenMessage(frame.text);
    if (!message || (message.t === "propose" && !this.withinRate(session, from, "proposals"))) return;
    const received = this.now();
    void this.enqueue(session, async () => {
      const { did, reason } = await verifyListenFrame(frame, message, { room: session.room, from, selfPeerId: this.peerId,
        selfDid: session.identity.did, nonces: this.nonces, now: Date.now() });
      if (this.session !== session) return;
      if (did === undefined) {
        networkDiagnostics.record("p2p", "warn", () => ({ event: "rejected", room: "listen", reason }));
        return;
      }
      await (session.role === "host" ? this.receiveAsHost(session, from, did, message, received)
        : this.receiveAsMember(session, from, did, message, received));
    });
  }

  /** `did` signed the message. `from` only says where to send the answer. */
  private async receiveAsHost(session: Session, from: string, did: string, message: ListenMessage, received: number): Promise<void> {
    const member = () => session.state!.members.find(item => item.peerId === from && item.did === did);
    const term = session.state!.succession!.length;
    if (message.t === "leave") {
      this.forget(session, from, did);
      if (member()) this.removeMember(session, from);
    } else if (message.t === "ping") {
      const peer = session.present.get(from);
      // An old version whose link names this host shows that only by pinging it.
      if (!member() && term && peer?.did === did && peer.host === undefined) await this.addMember(session, from, did, false);
      if (member()) await this.send(session, from, { t: "pong", v: 1, t0: message.t0, t1: received, t2: this.now() });
    } else if (message.t === "propose") {
      if (session.state!.guestControl && member()) this.proposed(message.action);
    } else if (message.t === "state") {
      await this.meetHost(session, from, message.state);
    } else if (message.t === "join") {
      this.seen(session, from, did, message.host);
      if (message.host === undefined ? term > 0 && !member() : message.host !== session.identity.did) {
        // It follows another host, or an old version may still be waiting for one.
        if (member()) this.removeMember(session, from);
        await this.sendState(session, from);
      } else await this.addMember(session, from, did, message.host !== undefined);
    }
  }

  private forget(session: Session, peerId: string, did: string): void {
    if (session.present.get(peerId)?.did === did) session.present.delete(peerId);
  }

  private async addMember(session: Session, peerId: string, did: string, canHost: boolean): Promise<void> {
    const listed = () => session.state!.members.some(item => item.peerId === peerId && item.did === did);
    let changed = false;
    if (!listed()) {
      const term = session.state!.succession!.length + 1;
      const grant = canHost && term <= MAX_LISTEN_HANDOVERS
        ? await signHandover(session.identity, session.room, term, did) : undefined;
      if (this.session !== session) return;
      const cutOff = this.cutOff(session);
      changed = this.apply(session, { type: "join", member: { did, peerId, ...(grant ? { grant } : {}) } });
      if (changed) {
        session.yieldUntil = cutOff && !canHost ? this.now() + HANDOVER_TIMEOUT_MS : 0;
        session.aloneSince = undefined;
        session.confirmed = true;
      }
    }
    if (listed()) await this.sendState(session, changed ? "" : peerId);
  }

  /** Two hosts met, for example after a network split. At most one of them gives way. */
  private async meetHost(session: Session, from: string, rival: ListenRoomState): Promise<void> {
    if (rival.hostPeerId !== from || !await verifySuccession(rival, session.room, session.pinnedDid) || this.session !== session) return;
    const own = session.state!;
    const cutOff = this.cutOff(session);
    const term = own.succession!.length;
    const rivalTerm = rival.succession?.length ?? 0;
    // A host that members can still reach never gives way, whatever the rival claims.
    const yields = this.followed(session, rival.hostDid) ? cutOff
      : !own.members.length && (cutOff || !session.confirmed) &&
        (rivalTerm < term || (rivalTerm === term && rival.hostDid < own.hostDid));
    if (yields) {
      await this.send(session, "", { t: "leave", v: 1, handover: true });
      await this.follow(session, rival);
    } else if (own.members.length && !rival.members.length) await this.sendState(session, from);
  }

  private cutOff(session: Session): boolean {
    const now = this.now();
    return now < session.yieldUntil || (session.aloneSince !== undefined && now - session.aloneSince >= HANDOVER_TIMEOUT_MS);
  }

  private seen(session: Session, peerId: string, did: string, host: string | undefined): void {
    const { present } = session;
    if (!present.has(peerId) && present.size >= MAX_TRACKED_PEERS) {
      for (const [id, peer] of present) if (this.now() - peer.at > HANDOVER_TIMEOUT_MS) present.delete(id);
      if (present.size >= MAX_TRACKED_PEERS) return;
    }
    present.set(peerId, { did, host, at: this.now() });
  }

  private reachable(session: Session) {
    return [...session.present.values()].filter(peer => this.now() - peer.at <= HANDOVER_TIMEOUT_MS);
  }

  /** Somebody other than that host says they follow it. */
  private followed(session: Session, hostDid: string): boolean {
    return this.reachable(session).some(peer => peer.host === hostDid && peer.did !== hostDid);
  }

  private hostGone(session: Session): boolean {
    return session.released || (session.lostAt !== undefined && this.now() - session.lostAt >= HANDOVER_TIMEOUT_MS);
  }

  /** Members of the last state, including this one, that are here and not following a new host yet. */
  private remaining(session: Session) {
    const waiting = new Set(this.reachable(session)
      .filter(peer => peer.host === undefined || peer.host === session.hostDid).map(peer => peer.did));
    return session.last!.members.filter(member => member.did === session.identity.did || waiting.has(member.did));
  }

  /** Becomes host when the host is gone and this is the reachable successor with the lowest DID. */
  private async elect(session: Session): Promise<void> {
    const last = session.last;
    if (session.role !== "member" || !session.ready || !last?.succession || !this.hostGone(session)) return;
    const did = session.identity.did;
    const remaining = this.remaining(session);
    const grant = remaining.find(member => member.did === did)?.grant;
    if (!grant || remaining.some(member => member.grant && member.did < did)) return;
    // Without a goodbye, the smaller part of a split room must not continue on its own.
    const total = last.members.length + 1;
    if (!session.released && total > 2 && remaining.length * 2 <= total) return;
    session.role = "host";
    session.state = { ...last, hostDid: did, hostPeerId: this.peerId, members: [], anchorMs: last.anchorMs - session.offsetMs,
      rev: last.rev + 1, succession: [...last.succession, { did: last.hostDid, sig: grant }], guestControl: undefined };
    session.hostDid = did;
    session.last = undefined;
    session.released = false;
    session.samples = [];
    session.pings.clear();
    session.aloneSince = this.now();
    session.yieldUntil = 0;
    session.confirmed = false;
    session.status = "synced";
    this.emit(session);
    await this.sendState(session, "");
  }

  /** Whether a member may switch to this host. Its proof has been verified. */
  private async acceptsHost(session: Session, from: string, state: ListenRoomState): Promise<boolean> {
    if (state.hostPeerId !== from || !this.hostGone(session) ||
      !await verifySuccession(state, session.room, session.pinnedDid) || this.session !== session) return false;
    const last = session.last;
    if (!last) return true;
    const hosts = [...(state.succession ?? []).map(item => item.did), state.hostDid];
    const term = last.succession?.length ?? 0;
    if (hosts[term] === last.hostDid && hosts.length > term + 1) {
      const next = hosts[term + 1];
      return last.members.some(member => member.grant && member.did === next) &&
        (hosts.length > term + 2 || this.followed(session, next) ||
          !this.remaining(session).some(member => member.grant && member.did < next));
    }
    // The last host gave way to an earlier host, or to one that took over at the same time.
    return !!last.succession?.some(item => item.did === state.hostDid) || (session.released && hosts.length === term + 1);
  }

  private async follow(session: Session, state: ListenRoomState): Promise<void> {
    session.role = "member";
    session.hostDid = state.hostDid;
    session.state = session.last = state;
    session.offsetMs = 0;
    session.lostAt = undefined;
    session.released = false;
    session.samples = [];
    session.pings.clear();
    session.status = "waiting";
    this.emit(session);
    await this.sendJoin(session, "");
    await this.ping(session);
  }

  /** `did` signed the message. */
  private async receiveAsMember(session: Session, from: string, did: string, message: ListenMessage, received: number): Promise<void> {
    if (message.t === "join") {
      this.seen(session, from, did, message.host);
    } else if (message.t === "state") {
      // The invite names the host; another one may drive playback only after a valid handover.
      if (did !== session.hostDid) {
        if (await this.acceptsHost(session, from, message.state)) await this.follow(session, message.state);
        return;
      }
      if (session.released) return;
      const first = !session.state;
      const next = applyListenState(session.state, message.state, from, did);
      if (!next || next === session.state) return;
      session.state = session.last = next;
      session.lostAt = undefined;
      this.emit(session);
      if (first) await this.ping(session);
    } else if (!session.state || from !== session.state.hostPeerId || did !== session.state.hostDid) {
      if (message.t !== "leave") return;
      this.forget(session, from, did);
      if (session.last) session.last = { ...session.last,
        members: session.last.members.filter(member => member.peerId !== from || member.did !== did) };
    } else if (message.t === "pong") {
      if (!session.pings.delete(message.t0)) return;
      const sample = clockSample(message.t0, message.t1, message.t2, received);
      if (!sample) return;
      const first = !session.samples.length;
      session.samples = [...session.samples, sample].slice(-MAX_CLOCK_SAMPLES);
      session.offsetMs = bestClockSample(session.samples)!.offsetMs;
      session.status = "synced";
      if (first) this.emit(session);
    } else if (message.t === "leave" && message.handover && session.state.succession) {
      session.released = true;
      this.forget(session, from, did);
      this.forgetPeers(session);
      session.status = "waiting";
      this.emit(session);
      // A successor that was faster than this goodbye answers with its state.
      await this.sendJoin(session, "");
      await this.elect(session);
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
    if (!next.members.length) session.aloneSince ??= this.now();
    if (announce && (event.type === "join" || event.type === "leave" || event.type === "control")) this.emit(session);
    return true;
  }

  private async ping(session: Session): Promise<void> {
    if (!session.state) return;
    const t0 = this.now();
    session.pings.add(t0);
    if (session.pings.size > MAX_CLOCK_SAMPLES) session.pings.delete(session.pings.values().next().value!);
    await this.send(session, session.state.hostPeerId, { t: "ping", v: 1, t0 });
  }

  private async sendJoin(session: Session, to: string): Promise<void> {
    // This peer may have become host since the join was queued.
    if (session.role === "member") await this.send(session, to, { t: "join", v: 1, host: session.hostDid });
  }

  private async sendState(session: Session, to: string): Promise<void> {
    // A host that has just given way has no state of its own to announce.
    if (session.role === "host") await this.send(session, to, { t: "state", v: 1, state: session.state! });
  }

  private async send(session: Session, to: string, message: ListenMessage): Promise<boolean> {
    return this.session === session && await this.transmit(session, to, message);
  }

  private async transmit(session: Session, to: string, message: ListenMessage): Promise<boolean> {
    const text = session.ready ? encodeListenMessage(message) : undefined;
    if (!text) return false;
    try {
      const payload = await signListenFrame(session.identity, { room: session.room, from: this.peerId, to }, text);
      if (!session.ready) return false;
      this.node.sendMessage(to, payload, DELIVERY_RELIABLE, session.room);
      return true;
    } catch (error) {
      networkDiagnostics.record("p2p", "warn", () => ({ event: "send-failed", room: "listen", error }));
      return false;
    }
  }

  private emit(session: Session): void {
    if (this.session !== session) return;
    const best = bestClockSample(session.samples);
    this.changed({ role: session.role, status: session.status, selfDid: session.identity.did, hostDid: session.hostDid,
      members: session.state?.members.map(member => member.did) ?? [],
      ...(session.state?.guestControl ? { guestControl: true } : {}) },
    session.role === "member" && session.status === "synced" && session.state && best
      ? { state: session.state, offsetMs: best.offsetMs } : undefined);
  }

  private enqueue(session: Session, operation: () => Promise<unknown>): Promise<unknown> {
    session.queue = session.queue.then(() => this.session === session ? operation() : undefined)
      .catch(error => networkDiagnostics.record("p2p", "warn", () => ({ event: "send-failed", room: "listen", error })));
    return session.queue;
  }
}
