import { friendInviteDisplayKey, LISTEN_INVITE_LIFETIME_MS } from "../shared/friends";
import { deriveInviteRoom, derivePairRoom } from "./friend-protocol";
import { importFriendPairKey } from "./friend-crypto";
import type { FriendExchangeKeys } from "./friend-crypto";
import { FriendAdmission } from "./friend-admission";
import type { Room, RequestRetry } from "./friend-store";
import { networkDiagnostics } from "../shared/network-diagnostics";
import { connectionRetryDelay, MAX_CONNECTION_RETRIES } from "../shared/connection-retry";

const JOIN_TIMEOUT = 60_000;
const MAX_REJOIN_DELAY = 60_000;

export abstract class FriendRooms extends FriendAdmission {
  protected readonly authenticated = new Map<string, string>();
  protected readonly awaiting = new Map<string, number>();
  protected readonly exchanges = new Map<string, FriendExchangeKeys>();
  protected readonly requestRetries = new Map<string, RequestRetry>();
  protected readonly rejectedRequests = new Map<string, string>();
  /** The room secret stays in memory here; other extension pages see only who sent the invite and when. */
  protected readonly listenInvites = new Map<string, { secret: string; receivedAt: number }>();

  protected abstract announce(room: Room, to?: string): Promise<void>;

  protected async syncRooms(): Promise<void> {
    if (this.stopped) return;
    const wanted = new Map<string, Pick<Room, "kind" | "did" | "pairKey">>();
    this.saved.invites = this.saved.invites.filter(invite => {
      if (invite.exp > this.now()) return true;
      this.storage.removeItem(friendInviteDisplayKey(invite.id));
      return false;
    });
    for (const item of this.saved.outgoing) if (item.status === "pending" && item.invite.exp <= this.now()) item.status = "expired";
    for (const invite of this.saved.invites) wanted.set(await deriveInviteRoom(invite.secret), { kind: "invite", did: invite.id });
    for (const item of this.saved.outgoing) if (item.status === "pending") wanted.set(await deriveInviteRoom(item.invite.secret), { kind: "outgoing", did: item.invite.secret });
    for (const { did, pairKey, nextPairKey } of this.saved.friends) {
      wanted.set(await derivePairRoom(this.identity.did, did, pairKey), { kind: "friend", did, pairKey });
      if (nextPairKey) wanted.set(await derivePairRoom(this.identity.did, did, nextPairKey), { kind: "friend", did, pairKey: nextPairKey });
    }
    if (this.stopped) return;
    for (const [id, room] of this.rooms) if (!wanted.has(id)) { this.close(room); this.rooms.delete(id); }
    this.pending = this.pending.filter(item => wanted.get(item.room)?.kind === "invite");
    for (const [id, kind] of wanted) {
      let room = this.rooms.get(id);
      if (!room) {
        const key = kind.pairKey === undefined ? undefined : await importFriendPairKey(kind.pairKey);
        if (this.stopped) return;
        const entry: Room = { id, ...kind, key, ready: false, generation: 0, arrivals: [], senders: new Map(), unsubscribe: () => {}, joinedAt: 0, readyAt: 0, retryAt: 0, retries: 0 };
        entry.unsubscribe = this.manager.subscribe(id, (type, from, payload) => this.receive(entry, type, from, payload));
        room = entry;
        this.rooms.set(id, room);
      }
      if (!room.lease && this.now() >= room.retryAt) this.join(room);
    }
  }

  protected join(room: Room): void {
    networkDiagnostics.record("p2p", "info", () => ({ event: "join-start", room: room.kind === "friend" ? "pair" : room.kind }));
    const generation = ++room.generation;
    room.joinedAt = this.now();
    try {
      const lease = this.manager.acquire(room.id);
      room.lease = lease;
      void Promise.resolve(lease.ready).then(() => this.enqueue(async () => {
        if (this.stopped || room.generation !== generation || this.rooms.get(room.id) !== room) return;
        room.ready = true;
        networkDiagnostics.record("p2p", "info", () => ({ event: "joined", room: room.kind === "friend" ? "pair" : room.kind }));
        room.readyAt = this.now();
        await this.announce(room);
      }), error => this.enqueue(async () => {
        networkDiagnostics.record("p2p", "warn", () => ({ event: "join-failed", room: room.kind === "friend" ? "pair" : room.kind, error }));
        if (room.generation === generation) this.disconnect(room);
      })).catch(() => {});
    } catch (error) {
      networkDiagnostics.record("p2p", "warn", () => ({ event: "join-failed", room: room.kind === "friend" ? "pair" : room.kind, error }));
      this.disconnect(room);
    }
  }

  protected disconnect(room: Room): void {
    networkDiagnostics.record("p2p", "info", () => ({ event: "leave", room: room.kind === "friend" ? "pair" : room.kind }));
    room.retryAt = Infinity;
    if (!this.stopped && room.retries < MAX_CONNECTION_RETRIES) {
      const delayMs = connectionRetryDelay(room.retries++, 1_000, MAX_REJOIN_DELAY);
      room.retryAt = this.now() + delayMs;
      networkDiagnostics.record("p2p", "info", () => ({ event: "retry", room: room.kind === "friend" ? "pair" : room.kind, delayMs }));
    }
    if (room.did) this.songSharing?.disconnect(room.did);
    room.ready = false;
    room.generation++;
    const lease = room.lease;
    room.lease = undefined;
    for (const [key, did] of this.authenticated) if (key.startsWith(`${room.id}\n`)) { this.authenticated.delete(key); this.awaiting.delete(did); }
    lease?.release();
    if (!this.stopped) this.emit();
  }

  protected close(room: Room): void {
    this.exchanges.get(room.id)?.kemSecret.fill(0);
    this.exchanges.delete(room.id);
    clearTimeout(this.requestRetries.get(room.id)?.timer);
    this.requestRetries.delete(room.id);
    for (const key of this.rejectedRequests.keys()) if (key.startsWith(`${room.id}\n`)) this.rejectedRequests.delete(key);
    try { this.disconnect(room); }
    finally { room.unsubscribe(); }
  }

  protected async pulse(): Promise<void> {
    const expired = this.saved.invites.some(invite => invite.exp <= this.now()) || this.saved.outgoing.some(item => item.status === "pending" && item.invite.exp <= this.now());
    for (const room of this.rooms.values()) {
      if (!room.lease) continue;
      if ((!room.ready && this.now() - room.joinedAt >= JOIN_TIMEOUT) ||
          (room.ready && this.node.isRoomJoined?.(room.id) === false)) this.disconnect(room);
      else if (room.ready && this.now() - room.readyAt >= JOIN_TIMEOUT) room.retries = 0;
    }
    await this.syncRooms();
    for (const room of this.rooms.values()) if (room.ready) await this.announce(room);
    const invites = this.listenInvites.size;
    for (const [did, invite] of this.listenInvites) {
      if (this.now() - invite.receivedAt >= LISTEN_INVITE_LIFETIME_MS) this.listenInvites.delete(did);
    }
    if (expired) this.persist();
    else if (this.listenInvites.size !== invites) this.emit();
  }
}
