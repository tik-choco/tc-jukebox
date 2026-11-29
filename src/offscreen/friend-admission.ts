import { EVENT_RAW, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_ALL_CONNECTIONS_LOST, EVENT_ROOM_JOIN_FAILED, EVENT_NEIGHBORS } from "@tik-choco/mistlib-web";
import { decodeFriendMessage, MAX_FRIEND_MESSAGE_BYTES } from "./friend-protocol";
import { FriendStore } from "./friend-store";
import type { Room, Received, FriendRequest } from "./friend-store";
import { recordWire } from "./network-diagnostics";

const MAX_RECEIVED = 256;
const MAX_INVITE_REQUEST_BYTES = 4096;
export const MAX_ROOM_SENDERS = 256;
const MAX_PEER_CONTROLS = 128;
const encoder = new TextEncoder();

function fitsWireLimit(payload: unknown, limit: number): boolean {
  if (typeof payload === "string") return payload.length <= limit &&
    (payload.length * 3 <= limit || encoder.encode(payload).byteLength <= limit);
  return (payload instanceof Uint8Array || payload instanceof ArrayBuffer) && payload.byteLength <= limit;
}

export function cacheableProof(proof: FriendRequest["proof"], now: number): boolean {
  // Within this window mistseed's delegation time check cannot change the result.
  const delegation = proof.delegation;
  return !delegation || (Date.parse(delegation.iat) <= now && now <= Date.parse(delegation.exp));
}

export function requestFingerprint({ proof, mac, keyOffer }: FriendRequest): string {
  return JSON.stringify([proof, mac, keyOffer]);
}

export abstract class FriendAdmission extends FriendStore {
  protected readonly rooms = new Map<string, Room>();
  protected readonly received: Received[] = [];
  protected readonly controls = new Map<string, Received>();
  protected receiving = false;

  protected abstract event(received: Received): Promise<void>;

  protected receive(room: Room, type: number, from: string, payload: unknown): void {
    if (this.stopped || this.rooms.get(room.id) !== room) return;
    if (from.length > 128 || from.includes("\n")) {
      if (type === EVENT_RAW) recordWire(room.kind === "friend" ? "pair" : room.kind, "", "receive", payload, "sender");
      return;
    }
    if (type === EVENT_RAW) {
      if (this.received.length + Number(this.receiving) >= MAX_RECEIVED) {
        recordWire(room.kind === "friend" ? "pair" : room.kind, from, "receive", payload, "queue-limit");
        return;
      }
      const limit = room.kind === "invite" ? MAX_INVITE_REQUEST_BYTES : MAX_FRIEND_MESSAGE_BYTES;
      if (!from || from === this.peerId) {
        recordWire(room.kind === "friend" ? "pair" : room.kind, from, "receive", payload, "sender");
        return;
      }
      if (!fitsWireLimit(payload, limit)) {
        recordWire(room.kind === "friend" ? "pair" : room.kind, from, "receive", payload, "length");
        return;
      }
      if (!this.admitMessage(room, from, payload)) {
        recordWire(room.kind === "friend" ? "pair" : room.kind, from, "receive", payload, "rate-limit");
        return;
      }
    } else {
      if (type === EVENT_NEIGHBORS) {
        if (from || payload !== null) return;
      } else if (type === EVENT_PEER_CONNECTED) {
        if (!from || from === this.peerId || room.kind === "invite") return;
      } else if (type === EVENT_PEER_DISCONNECTED) {
        if (!from || room.kind !== "friend") return;
        // Earlier data from this peer must not restore authentication after the loss.
        for (let i = this.received.length - 1; i >= 0; i--) {
          const queued = this.received[i];
          if (queued.room === room && queued.from === from) this.received.splice(i, 1);
        }
      } else if (type !== EVENT_ALL_CONNECTIONS_LOST && type !== EVENT_ROOM_JOIN_FAILED) return;
      payload = null;
      // Transport control must survive data floods. Repeated notifications coalesce.
      // ルーム単位の通知 (全切断・参加失敗・トポロジー更新) はルーム数までしか増えないので必ず保持する。
      // ピア単位の通知 (接続・切断) は上限を設け、あふれたら接続通知から捨てる (接続は hello で再検出できるが、切断は認証の取り消しに使うため)。
      const roomLevel = type === EVENT_ALL_CONNECTIONS_LOST || type === EVENT_ROOM_JOIN_FAILED || type === EVENT_NEIGHBORS;
      const key = `${room.id}\n${room.generation}\n${type}\n${roomLevel ? "" : from}`;
      if (!this.controls.has(key) && !roomLevel && !this.makeRoomForPeerControl(type)) return;
      this.controls.delete(key);
      this.controls.set(key, { room, generation: room.generation, type, from, payload });
      this.drainReceived();
      return;
    }
    this.received.push({ room, generation: room.generation, type, from, payload });
    this.drainReceived();
  }

  /** ピア単位の制御通知の枠を確保する。確保できなければ false (この通知は捨てる)。 */
  protected makeRoomForPeerControl(type: number): boolean {
    const peerEntries = [...this.controls].filter(([, item]) =>
      item.type === EVENT_PEER_CONNECTED || item.type === EVENT_PEER_DISCONNECTED);
    if (peerEntries.length < MAX_PEER_CONTROLS) return true;
    // 古い接続通知を優先して捨てる。切断通知しか無いときは、新しい接続通知の方を捨てる。
    const victim = peerEntries.find(([, item]) => item.type === EVENT_PEER_CONNECTED)
      ?? (type === EVENT_PEER_DISCONNECTED ? peerEntries[0] : undefined);
    if (!victim) return false;
    this.controls.delete(victim[0]);
    return true;
  }

  protected admitMessage(room: Room, from: string, payload: unknown): boolean {
    const now = this.now();
    const inviting = room.kind === "invite";
    const peerInterval = inviting ? 10_000 : 1000;
    const peerLimit = inviting ? 1 : 16;
    const previous = room.senders.get(from)?.verified;
    const request = inviting && previous?.result ? decodeFriendMessage(payload) : undefined;
    const cached = request?.t === "friend-req" && request.keyOffer &&
      cacheableProof(request.proof, Date.now()) && cacheableProof(request.keyOffer.proof, Date.now()) &&
      previous?.fingerprint === requestFingerprint(request);
    while (room.arrivals.length && now - room.arrivals[0] >= 1000) room.arrivals.shift();
    if (!cached && room.arrivals.length >= (inviting ? 5 : 32)) return false;
    let sender = room.senders.get(from);
    if (!sender) {
      if (room.senders.size >= MAX_ROOM_SENDERS) {
        for (const [peer, window] of room.senders) if (now - window.since >= peerInterval) room.senders.delete(peer);
        if (room.senders.size >= MAX_ROOM_SENDERS) return false;
      }
      sender = { since: now, count: 0 };
      room.senders.set(from, sender);
    } else if (now - sender.since >= peerInterval) {
      sender.since = now;
      sender.count = 0;
    }
    if (sender.count >= peerLimit) return false;
    sender.count++;
    if (!cached) room.arrivals.push(now);
    return true;
  }

  protected drainReceived(): void {
    if (this.stopped || this.receiving) return;
    const control = this.controls.entries().next().value;
    const next = control ? control[1] : this.received.shift();
    if (control) this.controls.delete(control[0]);
    if (!next) return;
    this.receiving = true;
    // Schedule one receive at a time so queued local commands run ahead of the backlog.
    const done = () => { this.receiving = false; this.drainReceived(); };
    void this.enqueue(() => this.event(next)).then(done, done);
  }

  protected isCurrent({ room, generation }: Received): boolean {
    return !this.stopped && this.rooms.get(room.id) === room && room.generation === generation;
  }
}
