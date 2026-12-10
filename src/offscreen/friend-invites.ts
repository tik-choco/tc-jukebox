import { localizedMessage as t } from "../shared/localized-message";
import type { FriendCommand, FriendReply, FriendTrack } from "../shared/friends";
import { friendInviteDisplayKey, MAX_FRIENDS, shortDid } from "../shared/friends";
import { parseInvite, deriveInviteRoom, createInvite, encodeInvite, randomSecret, signFriendProof, requestMac, verifyFriendProof, verifyRequestMac } from "./friend-protocol";
import type { FriendMessage } from "./friend-protocol";
import { createFriendExchangeKey, signFriendKeyOffer, verifyFriendKeyOffer, deriveFriendApprovalKey, sealFriendPayload } from "./friend-crypto";
import { MAX_ROOM_SENDERS, cacheableProof, requestFingerprint } from "./friend-admission";
import { FriendRooms } from "./friend-rooms";
import type { Room, RequestRetry, FriendRequest, SavedInvite, VerifiedRequest } from "./friend-store";
import { networkDiagnostics } from "../shared/network-diagnostics";

export abstract class FriendInvites extends FriendRooms {
  protected readonly advertised = new Map<string, number>();
  protected published = { rev: 0, tracks: [] as FriendTrack[] };

  protected abstract remove(did: string, sendBye: boolean): Promise<void>;
  protected abstract requestLibrary(room: Room, from: string, did: string, rev: number | undefined): void;
  protected abstract send(room: Room, to: string, message: FriendMessage): Promise<void>;
  protected abstract sendAuthenticated(room: Room, message: FriendMessage): Promise<void>;

  protected async execute(command: FriendCommand): Promise<FriendReply> {
    if (command.type === "preview" || command.type === "request") {
      const invite = await parseInvite(command.link, this.now());
      if (!invite) return { ok: false, error: t("friendsInvalidInvite") };
      if (invite.did === this.identity.did) return { ok: false, error: t("friendsOwnInvite") };
      if (command.type === "preview") return { ok: true, invite: { did: invite.did, name: invite.name, exp: invite.exp } };
      if (typeof command.name !== "string" || [...command.name].length > 40) return { ok: false, error: t("friendsInvalidName") };
      const name = command.name.trim() || shortDid(this.identity.did);
      if (this.saved.friends.length >= MAX_FRIENDS && !this.saved.friends.some(friend => friend.did === invite.did)) return { ok: false, error: t("friendsLimitError") };
      if (!this.saved.outgoing.some(item => item.invite.secret === invite.secret)) {
        if (this.saved.outgoing.length >= 50) this.saved.outgoing.shift();
        this.saved.outgoing.push({ invite, name, priorPairKey: this.saved.friends.find(friend => friend.did === invite.did)?.pairKey, status: "pending" });
      } else Object.assign(this.saved.outgoing.find(item => item.invite.secret === invite.secret)!, { name, priorPairKey: this.saved.friends.find(friend => friend.did === invite.did)?.pairKey, status: "pending" });
      await this.syncRooms();
      const room = this.rooms.get(await deriveInviteRoom(invite.secret));
      if (room) {
        clearTimeout(this.requestRetries.get(room.id)?.timer);
        this.requestRetries.delete(room.id);
      }
      if (room?.ready) await this.announce(room);
    } else if (command.type === "create") {
      if (typeof command.name !== "string" || [...command.name].length > 40) return { ok: false, error: t("friendsInvalidName") };
      if (this.saved.invites.length >= 50) return { ok: false, error: t("friendsInviteLimit") };
      const invite = await createInvite(this.identity, command.name.trim() || shortDid(this.identity.did), this.now());
      const id = crypto.randomUUID();
      this.saved.invites.push({ ...invite, id, createdAt: this.now() });
      this.storage.setItem(friendInviteDisplayKey(id), encodeInvite(invite));
      await this.syncRooms();
      this.persist();
      return { ok: true, inviteId: id };
    } else if (command.type === "revoke") {
      const invite = this.saved.invites.find(item => item.id === command.id);
      const room = invite && await deriveInviteRoom(invite.secret);
      this.saved.invites = this.saved.invites.filter(item => item.id !== command.id);
      this.storage.removeItem(friendInviteDisplayKey(command.id));
      if (room) this.pending = this.pending.filter(item => item.room !== room);
      await this.syncRooms();
    } else if (command.type === "approve" || command.type === "reject") {
      const pending = this.pending.find(item => item.id === command.id);
      if (!pending || !this.rooms.has(pending.room)) return { ok: false, error: t("friendsRequestUnavailable") };
      const invite = this.inviteForRoom(pending.room);
      if (!invite) return { ok: false, error: t("friendsRequestUnavailable") };
      const room = this.rooms.get(pending.room)!;
      const proof = await signFriendProof(this.identity, room.id, this.peerId);
      if (command.type === "reject") {
        this.rejectedRequests.set(`${room.id}\n${pending.did}`, pending.fingerprint);
        if (this.rejectedRequests.size > MAX_ROOM_SENDERS) this.rejectedRequests.delete(this.rejectedRequests.keys().next().value!);
        await this.sendInviteReply(room, pending.from, pending.peerPublic, { t: "friend-no", v: 1, proof });
      }
      else {
        const existing = this.saved.friends.find(friend => friend.did === pending.did);
        if (!existing && this.saved.friends.length >= MAX_FRIENDS) return { ok: false, error: t("friendsLimitError") };
        const friend = { did: pending.did, name: pending.name, pairKey: existing?.pairKey ?? randomSecret(), addedAt: existing?.addedAt ?? this.now() };
        this.saveFriend(friend);
        this.persist();
        await this.sendInviteReply(room, pending.from, pending.peerPublic, { t: "friend-ok", v: 1, proof, name: invite.name, pairKey: friend.pairKey });
        await this.syncRooms();
      }
      this.pending = this.pending.filter(item => item.id !== command.id);
    } else if (command.type === "remove") await this.remove(command.did, true);
    this.persist();
    return { ok: true };
  }

  protected inviteForRoom(id: string): SavedInvite | undefined {
    const room = this.rooms.get(id);
    return this.saved.invites.find(invite => invite.id === room?.did && invite.exp > this.now());
  }

  protected async announce(room: Room, to = ""): Promise<void> {
    if (!room.ready) return;
    if (room.kind === "friend") {
      await this.send(room, to, { t: "friend-hello", v: 1, proof: await signFriendProof(this.identity, room.id, this.peerId), rev: this.published.rev });
      for (const [key, did] of this.authenticated) if (key.startsWith(`${room.id}\n`)) this.requestLibrary(room, key.slice(room.id.length + 1), did, this.advertised.get(did));
    } else if (room.kind === "outgoing") {
      const item = this.saved.outgoing.find(item => item.invite.secret === room.did && item.status === "pending");
      if (!item || item.invite.exp <= this.now()) return;
      if ((this.requestRetries.get(room.id)?.nextAt ?? 0) > this.now()) return;
      let keys = this.exchanges.get(room.id);
      if (!keys) { keys = await createFriendExchangeKey(); this.exchanges.set(room.id, keys); }
      await this.send(room, "", { t: "friend-req", v: 1, name: item.name, proof: await signFriendProof(this.identity, room.id, this.peerId), mac: await requestMac(item.invite.secret, this.identity.did, room.id), keyOffer: await signFriendKeyOffer(this.identity, keys, room.id, this.peerId) });
      this.scheduleRequest(room, this.requestRetries.get(room.id)?.acknowledged ?? false);
    }
  }

  protected scheduleRequest(room: Room, acknowledged: boolean): void {
    clearTimeout(this.requestRetries.get(room.id)?.timer);
    if (this.stopped || this.rooms.get(room.id) !== room) return;
    const delay = acknowledged ? 60_000 : 10_000 + Math.floor(Math.random() * 10_001);
    networkDiagnostics.record("p2p", "info", () => ({ event: "retry", room: "outgoing", delayMs: delay }));
    const retry: RequestRetry = { acknowledged, nextAt: this.now() + delay };
    retry.timer = setTimeout(() => { void this.enqueue(() => this.announce(room)); }, delay);
    this.requestRetries.set(room.id, retry);
  }

  protected async verifyInviteRequest(room: Room, from: string, message: FriendRequest, invite: SavedInvite): Promise<VerifiedRequest | undefined> {
    if (!message.keyOffer) return undefined;
    const now = Date.now();
    const sender = cacheableProof(message.proof, now) && cacheableProof(message.keyOffer.proof, now) ? room.senders.get(from) : undefined;
    const fingerprint = requestFingerprint(message);
    if (sender?.verified?.fingerprint === fingerprint) return sender.verified.result;
    const did = await verifyFriendProof(message.proof, room.id, from, this.identity.did);
    const peerPublic = did && await verifyRequestMac(invite.secret, did, room.id, message.mac)
      ? await verifyFriendKeyOffer(message.keyOffer, room.id, from, did) : undefined;
    const result = did && peerPublic ? { did, peerPublic } : undefined;
    if (sender) sender.verified = { fingerprint, result };
    return result;
  }

  protected async sendInviteReply(room: Room, to: string, peerPublic: CryptoKey,
    message: Extract<FriendMessage, { t: "friend-ok" | "friend-no" | "friend-req-ack" }>): Promise<void> {
    const keys = await createFriendExchangeKey();
    const key = await deriveFriendApprovalKey(keys.privateKey, peerPublic, room.id);
    const sealed = await sealFriendPayload(key, room.id, this.peerId, JSON.stringify(message));
    await this.send(room, to, { t: "friend-approved", v: 1, keyOffer: await signFriendKeyOffer(this.identity, keys, room.id, this.peerId), ...sealed });
  }
}
