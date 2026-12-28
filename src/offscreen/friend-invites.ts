import { appErrorReply } from "../shared/app-error";
import type { FriendCommand, FriendReply, FriendTrack } from "../shared/friends";
import { friendInviteDisplayKey, MAX_FRIENDS, shortDid } from "../shared/friends";
import { parseInvite, deriveInviteRoom, createInvite, encodeInvite, randomSecret, requestMac, verifyFriendFrame, verifyRequestMac } from "./friend-protocol";
import type { FriendMessage } from "./friend-protocol";
import { createFriendExchange, createFriendExchangeKey, encapsulateFriendKey, exportFriendExchangeKey, FRIEND_KEX_SUITE, importFriendExchangeKey, deriveFriendApprovalKey, sealFriendPayload } from "./friend-crypto";
import type { FrameResult, SignedFrame } from "../core/signed-frame";
import { MAX_ROOM_SENDERS, requestFingerprint } from "./friend-admission";
import { FriendRooms } from "./friend-rooms";
import type { Room, RequestRetry, FriendRequest, SavedInvite, VerifiedRequest } from "./friend-store";
import { networkDiagnostics } from "../shared/network-diagnostics";
import { recordWire } from "./network-diagnostics";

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
      if (!invite) return appErrorReply(undefined, "friendsInvalidInvite");
      if (invite.did === this.identity.did) return appErrorReply(undefined, "friendsOwnInvite");
      if (command.type === "preview") return { ok: true, invite: { did: invite.did, name: invite.name, exp: invite.exp } };
      if (typeof command.name !== "string" || [...command.name].length > 40) return appErrorReply(undefined, "friendsInvalidName");
      const name = command.name.trim() || shortDid(this.identity.did);
      if (this.saved.friends.length >= MAX_FRIENDS && !this.saved.friends.some(friend => friend.did === invite.did)) return appErrorReply(undefined, "friendsLimitError");
      const known = this.saved.friends.find(friend => friend.did === invite.did);
      const priorPairKey = known?.nextPairKey ?? known?.pairKey;
      if (!this.saved.outgoing.some(item => item.invite.secret === invite.secret)) {
        if (this.saved.outgoing.length >= 50) this.saved.outgoing.shift();
        this.saved.outgoing.push({ invite, name, priorPairKey, status: "pending" });
      } else Object.assign(this.saved.outgoing.find(item => item.invite.secret === invite.secret)!, { name, priorPairKey, status: "pending" });
      await this.syncRooms();
      const room = this.rooms.get(await deriveInviteRoom(invite.secret));
      if (room) {
        clearTimeout(this.requestRetries.get(room.id)?.timer);
        this.requestRetries.delete(room.id);
      }
      if (room?.ready) await this.announce(room);
    } else if (command.type === "create") {
      if (typeof command.name !== "string" || [...command.name].length > 40) return appErrorReply(undefined, "friendsInvalidName");
      if (this.saved.invites.length >= 50) return appErrorReply(undefined, "friendsInviteLimit");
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
      if (!pending || !this.rooms.has(pending.room)) return appErrorReply(undefined, "friendsRequestUnavailable");
      const invite = this.inviteForRoom(pending.room);
      if (!invite) return appErrorReply(undefined, "friendsRequestUnavailable");
      const room = this.rooms.get(pending.room)!;
      if (command.type === "reject") {
        this.rejectedRequests.set(`${room.id}\n${pending.did}`, pending.fingerprint);
        if (this.rejectedRequests.size > MAX_ROOM_SENDERS) this.rejectedRequests.delete(this.rejectedRequests.keys().next().value!);
        await this.sendInviteReply(room, pending.from, pending, { t: "friend-no", v: 1 });
      }
      else {
        const existing = this.saved.friends.find(friend => friend.did === pending.did);
        if (!existing && this.saved.friends.length >= MAX_FRIENDS) return appErrorReply(undefined, "friendsLimitError");
        // The friend may have used the hybrid method since this request arrived.
        if (!pending.keys.kemPublic && this.usesHybrid(pending.did)) return appErrorReply(undefined, "friendsRequestUnavailable");
        const pairKey = this.issuePairKey(pending.did, pending.name, pending.keys.kemPublic !== undefined);
        await this.sendInviteReply(room, pending.from, pending, { t: "friend-ok", v: 1, name: invite.name, pairKey });
        await this.syncRooms();
      }
      this.pending = this.pending.filter(item => item.id !== command.id);
    } else if (command.type === "remove") await this.remove(command.did, true);
    this.persist();
    return { ok: true };
  }

  /** True once this DID has used the hybrid method with us. From then on P-256 alone is refused. */
  protected usesHybrid(did: string): boolean {
    return this.saved.friends.some(friend => friend.did === did && (friend.kex !== undefined || friend.nextPairKey !== undefined)) ||
      this.pending.some(item => item.did === did && item.keys.kemPublic !== undefined) ||
      this.saved.outgoing.some(item => item.invite.did === did && item.status === "pending" && item.kex !== undefined);
  }

  /**
   * Saves the friend and returns the pair key to send. A pair key that once travelled under P-256 alone is not sent
   * again under the hybrid method: a new one takes its place when the friend shows up in the new pair room.
   */
  protected issuePairKey(did: string, name: string, hybrid: boolean): string {
    const existing = this.saved.friends.find(friend => friend.did === did);
    const friend = existing ? { ...existing, name }
      : { did, name, pairKey: randomSecret(), addedAt: this.now(), ...(hybrid ? { kex: FRIEND_KEX_SUITE } : {}) };
    if (hybrid && friend.kex === undefined) friend.nextPairKey ??= randomSecret();
    if (!existing || existing.name !== name || existing.nextPairKey !== friend.nextPairKey) {
      this.saveFriend(friend);
      this.persist();
    }
    return friend.nextPairKey ?? friend.pairKey;
  }

  protected inviteForRoom(id: string): SavedInvite | undefined {
    const room = this.rooms.get(id);
    return this.saved.invites.find(invite => invite.id === room?.did && invite.exp > this.now());
  }

  protected async announce(room: Room, to = ""): Promise<void> {
    if (!room.ready) return;
    if (room.kind === "friend") {
      await this.send(room, to, { t: "friend-hello", v: 1, rev: this.published.rev });
      for (const [key, did] of this.authenticated) if (key.startsWith(`${room.id}\n`)) this.requestLibrary(room, key.slice(room.id.length + 1), did, this.advertised.get(did));
    } else if (room.kind === "outgoing") {
      const item = this.saved.outgoing.find(item => item.invite.secret === room.did && item.status === "pending");
      if (!item || item.invite.exp <= this.now()) return;
      if ((this.requestRetries.get(room.id)?.nextAt ?? 0) > this.now()) return;
      let keys = this.exchanges.get(room.id);
      if (!keys) { keys = await createFriendExchange(); this.exchanges.set(room.id, keys); }
      await this.send(room, "", { t: "friend-req", v: 1, name: item.name, mac: await requestMac(item.invite.secret, this.identity.did, room.id), publicKey: keys.publicKey,
        kex: { suite: FRIEND_KEX_SUITE, kemPublic: keys.kemPublic } });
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

  /** Only a DID that passes `authorize` counts as the sender. `from` alone never does. */
  protected verify(room: Room, from: string, frame: SignedFrame,
    authorize: (did: string) => boolean | Promise<boolean>): Promise<FrameResult> {
    return verifyFriendFrame(frame, { room: room.id, from, selfPeerId: this.peerId, selfDid: this.identity.did,
      nonces: this.nonces, now: this.now() }, authorize);
  }

  protected async verifyInviteRequest(room: Room, from: string, frame: SignedFrame, message: FriendRequest,
    invite: SavedInvite): Promise<VerifiedRequest | undefined> {
    const { did, reason } = await this.verify(room, from, frame, did => verifyRequestMac(invite.secret, did, room.id, message.mac));
    if (did === undefined) {
      recordWire("invite", from, "receive", `${frame.auth}\n${frame.text}`, reason);
      return undefined;
    }
    if (!message.kex && this.usesHybrid(did)) {
      recordWire("invite", from, "receive", `${frame.auth}\n${frame.text}`, "version", message.t);
      return undefined;
    }
    if (!await importFriendExchangeKey(message.publicKey)) return undefined;
    const sender = room.senders.get(from);
    if (sender) sender.verified = requestFingerprint(message);
    return { did, keys: { publicKey: message.publicKey, kemPublic: message.kex?.kemPublic } };
  }

  protected async sendInviteReply(room: Room, to: string, { did, keys: peer }: VerifiedRequest,
    message: Extract<FriendMessage, { t: "friend-ok" | "friend-no" | "friend-req-ack" }>): Promise<void> {
    const { publicKey, kemPublic } = peer;
    if (kemPublic !== undefined) {
      const exchange = await encapsulateFriendKey({ publicKey, kemPublic }, { room: room.id, applicant: did, inviter: this.identity.did });
      if (!exchange) return;
      const sealed = await sealFriendPayload(exchange.key, room.id, this.peerId, JSON.stringify(message));
      await this.send(room, to, { t: "friend-approved", v: 2, suite: FRIEND_KEX_SUITE, publicKey: exchange.publicKey,
        kemCiphertext: exchange.kemCiphertext, ...sealed });
      return;
    }
    const peerPublic = await importFriendExchangeKey(publicKey);
    if (!peerPublic) return;
    const keys = await createFriendExchangeKey();
    const key = await deriveFriendApprovalKey(keys.privateKey, peerPublic, room.id);
    const sealed = await sealFriendPayload(key, room.id, this.peerId, JSON.stringify(message));
    await this.send(room, to, { t: "friend-approved", v: 1, publicKey: await exportFriendExchangeKey(keys.publicKey), ...sealed });
  }
}
