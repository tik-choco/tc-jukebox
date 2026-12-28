import { EVENT_RAW, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_ALL_CONNECTIONS_LOST, EVENT_ROOM_JOIN_FAILED, EVENT_NEIGHBORS } from "@tik-choco/mistlib-web";
import { MAX_FRIENDS } from "../shared/friends";
import { decodeFriendMessage, parseFriendFrame } from "./friend-protocol";
import { decapsulateFriendKey, FRIEND_KEX_SUITE, importFriendExchangeKey, deriveFriendApprovalKey, openFriendPayload } from "./friend-crypto";
import { requestFingerprint } from "./friend-admission";
import { FriendInvites } from "./friend-invites";
import { INTERVAL } from "./friend-store";
import type { Received } from "./friend-store";
import { recordRoomEvent, recordWire } from "./network-diagnostics";

const LISTEN_INVITE_INTERVAL = 5_000;

export abstract class FriendEvents extends FriendInvites {
  protected readonly replies = new Map<string, number>();
  /** Kept after an invite is dismissed so that the sender cannot repeat it at once. */
  private readonly listenInvited = new Map<string, number>();

  protected async event(received: Received): Promise<void> {
    if (!this.isCurrent(received)) return;
    const { room, type, from, payload } = received;
    if (type !== EVENT_RAW) recordRoomEvent(room.kind === "friend" ? "pair" : room.kind, type, from, payload);
    const { id } = room;
    const lost = type === EVENT_ALL_CONNECTIONS_LOST || type === EVENT_ROOM_JOIN_FAILED;
    const stale = type === EVENT_NEIGHBORS && room.ready && this.node.isRoomJoined?.(id) === false;
    if (lost || stale) {
      if (room.lease) this.disconnect(room);
      return;
    }
    if (type === EVENT_PEER_DISCONNECTED) {
      const did = this.authenticated.get(`${id}\n${from}`);
      if (did) this.songSharing?.disconnect(did);
      if (this.authenticated.delete(`${id}\n${from}`)) this.emit();
      return;
    }
    if (type === EVENT_PEER_CONNECTED) { await this.announce(room, from); return; }
    if (type !== EVENT_RAW || !room.ready || !from || from === this.peerId) return;
    let framed = payload;
    if (room.kind === "friend") {
      const sealed = decodeFriendMessage(payload);
      recordWire("pair", from, "receive", payload, sealed ? undefined : "format");
      if (sealed?.t !== "friend-sealed" || !room.key) return;
      framed = await openFriendPayload(room.key, id, from, sealed);
      if (!this.isCurrent(received)) return;
    }
    const frame = parseFriendFrame(framed);
    let message = frame && decodeFriendMessage(frame.text);
    if (room.kind !== "friend") recordWire(room.kind, from, "receive", payload, message ? undefined : "format");
    else {
      if (!frame || !message || !["friend-hello", "lib-req", "lib", "rev", "listen-invite", "friend-bye", "ai-song-offer", "ai-song-fetch", "ai-song-chunk", "ai-song-revoke", "ai-song-ack"].includes(message.t)) {
        recordWire("pair", from, "receive", payload, "authentication");
        return;
      }
      // Holding the pair key is not enough: a recorded or redirected message fails here.
      const { did, reason } = await this.verify(room, from, frame,
        did => did === room.did && this.saved.friends.some(friend => friend.did === did));
      if (!this.isCurrent(received)) return;
      recordWire("pair", from, "receive", payload, reason, message.t);
      if (did === undefined) return;
    }
    if (!frame || !message) return;
    if (room.kind === "invite") {
      if (message.t !== "friend-req") return;
      const invite = this.inviteForRoom(id);
      if (!invite) return;
      const verified = await this.verifyInviteRequest(room, from, frame, message, invite);
      if (!verified || !this.isCurrent(received) || this.inviteForRoom(id) !== invite) return;
      const { did, keys } = verified;
      const fingerprint = requestFingerprint(message);
      if (this.rejectedRequests.get(`${id}\n${did}`) === fingerprint) {
        await this.sendInviteReply(room, from, verified, { t: "friend-no", v: 1 });
        return;
      }
      const existing = this.saved.friends.find(friend => friend.did === did);
      if (existing) {
        const pairKey = this.issuePairKey(did, existing.name, keys.kemPublic !== undefined);
        await this.sendInviteReply(room, from, verified, { t: "friend-ok", v: 1, name: invite.name, pairKey });
        await this.syncRooms();
      } else {
        const pending = this.pending.find(item => item.room === id && item.did === did);
        const changed = !pending || pending.from !== from || pending.name !== message.name;
        if (pending) { pending.from = from; pending.name = message.name; pending.keys = keys; pending.fingerprint = fingerprint; }
        else if (this.pending.length < 100) this.pending.push({ id: crypto.randomUUID(), room: id, from, did, name: message.name, receivedAt: this.now(), keys, fingerprint });
        else return;
        if (changed) this.emit();
        await this.sendInviteReply(room, from, verified, { t: "friend-req-ack", v: 1, state: "pending" });
      }
      return;
    }
    if (room.kind === "outgoing") {
      const item = this.saved.outgoing.find(item => item.invite.secret === room.did && item.status === "pending");
      if (!item || item.invite.exp <= this.now()) return;
      if (message.t !== "friend-approved") return;
      const { did, reason } = await this.verify(room, from, frame, did => did === item.invite.did);
      if (did === undefined) {
        recordWire("outgoing", from, "receive", payload, reason, message.t);
        return;
      }
      const hybrid = message.v === 2;
      if (!hybrid && this.usesHybrid(did)) {
        recordWire("outgoing", from, "receive", payload, "version", message.t);
        return;
      }
      const keys = this.exchanges.get(id);
      if (!keys) return;
      let key: CryptoKey | undefined;
      if (message.v === 2) key = await decapsulateFriendKey(keys, message, { room: id, applicant: this.identity.did, inviter: did });
      else {
        const peerPublic = await importFriendExchangeKey(message.publicKey);
        key = peerPublic && await deriveFriendApprovalKey(keys.ecdh.privateKey, peerPublic, id);
      }
      const opened = key && await openFriendPayload(key, id, from, message);
      message = opened && decodeFriendMessage(opened) || undefined;
      if ((message?.t !== "friend-ok" && message?.t !== "friend-no" && message?.t !== "friend-req-ack") ||
        !this.isCurrent(received)) return;
      if (hybrid && item.kex === undefined) {
        item.kex = FRIEND_KEX_SUITE;
        this.persist();
      }
      if (message.t === "friend-req-ack") {
        this.scheduleRequest(room, true);
        return;
      }
      if (message.t === "friend-no") item.status = "rejected";
      else {
        if (message.name !== item.invite.name) {
          item.status = "failed";
          await this.syncRooms();
          this.persist();
          return;
        }
        if (this.saved.friends.length >= MAX_FRIENDS && !this.saved.friends.some(friend => friend.did === did)) return;
        const existing = this.saved.friends.find(friend => friend.did === did);
        const current = existing?.nextPairKey ?? existing?.pairKey;
        // Both sides may have approved each other. They keep the same key: a hybrid one first, then the smaller one.
        const crossed = current !== undefined && current !== item.priorPairKey &&
          hybrid === ((existing?.kex ?? existing?.nextPairKey) !== undefined);
        const pairKey = crossed ? [current, message.pairKey].sort()[0] : message.pairKey;
        // While the friend has not confirmed our own replacement key, the old pair room stays open.
        if (existing?.nextPairKey === pairKey) this.saveFriend({ ...existing, name: message.name });
        else this.saveFriend({ did, name: message.name, pairKey, addedAt: existing?.addedAt ?? this.now(), ...(hybrid ? { kex: FRIEND_KEX_SUITE } : {}) });
        this.saved.outgoing = this.saved.outgoing.filter(entry => entry !== item);
      }
      await this.syncRooms();
      this.persist();
      return;
    }
    if (message.t === "friend-hello") {
      const did = room.did!;
      const key = `${id}\n${from}`;
      const fresh = !this.authenticated.has(key);
      this.authenticated.set(key, did);
      const friend = this.saved.friends.find(friend => friend.did === did);
      if (friend?.nextPairKey && friend.nextPairKey === room.pairKey) {
        this.saveFriend({ did, name: friend.name, pairKey: friend.nextPairKey, addedAt: friend.addedAt, kex: FRIEND_KEX_SUITE });
        await this.syncRooms();
        this.persist();
      }
      if (message.rev !== undefined) this.advertised.set(did, message.rev);
      if (fresh) await this.announce(room, from);
      this.requestLibrary(room, from, did, message.rev);
      if (fresh) this.emit();
      if (fresh) void this.songSharing?.sync(did).catch(() => {});
      return;
    }
    const did = this.authenticated.get(`${id}\n${from}`);
    if (!did || did !== room.did) return;
    if (message.t === "ai-song-offer" || message.t === "ai-song-fetch" || message.t === "ai-song-chunk" || message.t === "ai-song-revoke" || message.t === "ai-song-ack") {
      void this.songSharing?.receive(did, message).catch(() => {});
      return;
    }
    if (message.t === "lib-req") {
      const last = this.replies.get(did);
      if (last !== undefined && this.now() - last < INTERVAL) return;
      this.replies.set(did, this.now());
      await this.send(room, from, { t: "lib", v: 1, ...this.published });
    } else if (message.t === "rev") {
      this.advertised.set(did, message.rev);
      this.requestLibrary(room, from, did, message.rev);
    } else if (message.t === "lib") {
      if (!this.awaiting.has(did) || this.awaiting.get(did) !== message.rev) return;
      this.awaiting.delete(did);
      this.saved.libraries[did] = { rev: message.rev, tracks: message.tracks, receivedAt: this.now() };
      this.persist();
    } else if (message.t === "listen-invite") {
      const last = this.listenInvited.get(did);
      if (last !== undefined && this.now() - last < LISTEN_INVITE_INTERVAL) return;
      this.listenInvited.set(did, this.now());
      this.listenInvites.set(did, { secret: message.secret, receivedAt: this.now() });
      this.emit();
    } else if (message.t === "friend-bye") {
      await this.remove(did, false);
      this.persist();
    }
  }
}
