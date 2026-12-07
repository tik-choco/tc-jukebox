import { EVENT_RAW, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_ALL_CONNECTIONS_LOST, EVENT_ROOM_JOIN_FAILED, EVENT_NEIGHBORS } from "@tik-choco/mistlib-web";
import { MAX_FRIENDS } from "../shared/friends";
import { verifyFriendProof, signFriendProof, decodeFriendMessage } from "./friend-protocol";
import { verifyFriendKeyOffer, deriveFriendApprovalKey, openFriendPayload } from "./friend-crypto";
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
    let message = decodeFriendMessage(payload);
    recordWire(room.kind === "friend" ? "pair" : room.kind, from, "receive", payload, message ? undefined : "format");
    if (!message) return;
    if (room.kind === "friend") {
      if (message.t !== "friend-sealed" || !room.key) return;
      const opened = await openFriendPayload(room.key, id, from, message);
      if (!this.isCurrent(received)) return;
      message = opened && decodeFriendMessage(opened) || undefined;
      if (!message || !["friend-hello", "lib-req", "lib", "rev", "listen-invite", "friend-bye", "ai-song-offer", "ai-song-fetch", "ai-song-chunk", "ai-song-revoke", "ai-song-ack"].includes(message.t)) {
        recordWire("pair", from, "receive", payload, "authentication");
        return;
      }
      recordWire("pair", from, "receive", payload, undefined, message.t);
    }
    if (room.kind === "invite") {
      if (message.t !== "friend-req") return;
      const invite = this.inviteForRoom(id);
      if (!invite) return;
      const verified = await this.verifyInviteRequest(room, from, message, invite);
      if (!verified || !this.isCurrent(received) || this.inviteForRoom(id) !== invite) return;
      const { did, peerPublic } = verified;
      const fingerprint = requestFingerprint(message);
      if (this.rejectedRequests.get(`${id}\n${did}`) === fingerprint) {
        await this.sendInviteReply(room, from, peerPublic, { t: "friend-no", v: 1, proof: await signFriendProof(this.identity, id, this.peerId) });
        return;
      }
      const existing = this.saved.friends.find(friend => friend.did === did);
      if (existing) {
        await this.sendInviteReply(room, from, peerPublic, { t: "friend-ok", v: 1, name: invite.name, proof: await signFriendProof(this.identity, id, this.peerId), pairKey: existing.pairKey });
      } else {
        const pending = this.pending.find(item => item.room === id && item.did === did);
        const changed = !pending || pending.from !== from || pending.name !== message.name;
        if (pending) { pending.from = from; pending.name = message.name; pending.peerPublic = peerPublic; pending.fingerprint = fingerprint; }
        else if (this.pending.length < 100) this.pending.push({ id: crypto.randomUUID(), room: id, from, did, name: message.name, receivedAt: this.now(), peerPublic, fingerprint });
        else return;
        if (changed) this.emit();
        await this.sendInviteReply(room, from, peerPublic, { t: "friend-req-ack", v: 1, state: "pending", proof: await signFriendProof(this.identity, id, this.peerId) });
      }
      return;
    }
    if (room.kind === "outgoing") {
      const item = this.saved.outgoing.find(item => item.invite.secret === room.did && item.status === "pending");
      if (!item || item.invite.exp <= this.now()) return;
      if (message.t === "friend-approved") {
        const keys = this.exchanges.get(id);
        const peerPublic = await verifyFriendKeyOffer(message.keyOffer, id, from, item.invite.did);
        if (!keys || !peerPublic) return;
        const key = await deriveFriendApprovalKey(keys.privateKey, peerPublic, id);
        const opened = await openFriendPayload(key, id, from, message);
        message = opened && decodeFriendMessage(opened) || undefined;
        if (message?.t !== "friend-ok" && message?.t !== "friend-no" && message?.t !== "friend-req-ack") return;
      } else return;
      const did = await verifyFriendProof(message.proof, id, from, this.identity.did);
      if (did !== item.invite.did || !this.isCurrent(received)) return;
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
        const pairKey = existing && existing.pairKey !== item.priorPairKey ? [existing.pairKey, message.pairKey].sort()[0] : message.pairKey;
        this.saveFriend({ did, name: message.name, pairKey, addedAt: existing?.addedAt ?? this.now() });
        this.saved.outgoing = this.saved.outgoing.filter(entry => entry !== item);
      }
      await this.syncRooms();
      this.persist();
      return;
    }
    if (message.t === "friend-hello") {
      const did = await verifyFriendProof(message.proof, id, from, this.identity.did);
      if (!did || did !== room.did || !this.isCurrent(received) || !this.saved.friends.some(friend => friend.did === did)) return;
      const key = `${id}\n${from}`;
      const fresh = !this.authenticated.has(key);
      this.authenticated.set(key, did);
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
