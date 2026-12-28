import { AppError, appErrorReply } from "../../../src/shared/app-error";
import type { DidSigner } from "@tik-choco/mistseed/identity";
import type { NodeTransport, RoomManager } from "../../../src/offscreen/host";
import { DELIVERY_RELIABLE } from "@tik-choco/mistlib-web";
import type { FriendCommand, FriendReply, FriendState, FriendTrack } from "../../../src/shared/friends";
import { friendInviteDisplayKey, LISTEN_INVITE_LIFETIME_MS } from "../../../src/shared/friends";
import { derivePairRoom, decodeFriendMessage, fitFriendTracks, signFriendFrame } from "./friend-protocol";
import type { FriendMessage } from "./friend-protocol";
import { sealFriendPayload } from "./friend-crypto";
import { FriendEvents } from "./friend-events";
import { INTERVAL } from "./friend-store";
import type { Room } from "./friend-store";
import { SongSharing, type SongSharingHooks } from "../../../src/offscreen/ai-song-sharing";
import { networkDiagnostics } from "../../../src/shared/network-diagnostics";
import { recordWire } from "../../../src/offscreen/network-diagnostics";

/** Private keys and invite capabilities stay in the offscreen origin storage. */
export class FriendNetwork extends FriendEvents {
  protected readonly requests = new Map<string, number>();
  protected serial: Promise<unknown> = Promise.resolve();

  constructor(node: NodeTransport, manager: RoomManager,
    identity: DidSigner, peerId: string,
    storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
    changed: (state: FriendState) => void, now = Date.now) {
    super(node, manager, identity, peerId, storage, changed, now);
  }

  start(): Promise<void> { return this.enqueue(() => this.initialize()); }

  setSongSharing(hooks: SongSharingHooks): void {
    this.songSharing?.disconnect();
    this.songSharing = new SongSharing(hooks, async (did, message) => {
      for (const room of this.rooms.values()) if (room.kind === "friend" && room.did === did && room.ready) await this.sendAuthenticated(room, message);
    }, did => !this.stopped && [...this.authenticated.values()].includes(did) && this.saved.friends.some(friend => friend.did === did),
    did => this.saved.friends.find(friend => friend.did === did)?.name ?? "");
  }

  async shareSong(id: string): Promise<void> {
    await this.songSharing?.share(id, [...new Set(this.authenticated.values())]);
  }

  async revokeSong(id: string): Promise<void> {
    await this.songSharing?.revoke(id, this.saved.friends.map(friend => friend.did));
  }

  snapshot(): FriendState {
    return {
      friends: this.saved.friends.map(({ did, name, addedAt }) => ({ did, name, addedAt, online: [...this.authenticated.values()].includes(did) })),
      invites: this.saved.invites.map(({ id, name, exp, createdAt }) => ({ id, name, exp, createdAt })),
      pending: this.pending.map(({ id, did, name, receivedAt }) => ({ id, did, name, receivedAt })),
      outgoing: this.saved.outgoing.map(({ invite, status }) => ({ did: invite.did, name: invite.name, status })),
      libraries: structuredClone(this.saved.libraries), removed: structuredClone(this.saved.removed),
      ...(this.listenInvites.size ? { listenInvites: [...this.listenInvites].map(([did, { receivedAt }]) => ({ did, receivedAt })) } : {}),
    };
  }

  /** False when the friend is not connected. */
  inviteToListen(did: string, secret: string): Promise<boolean> {
    return this.enqueue(async () => {
      const room = [...this.rooms.values()].find(item => item.kind === "friend" && item.did === did && item.ready);
      if (this.stopped || !room || ![...this.authenticated.values()].includes(did)) return false;
      await this.sendAuthenticated(room, { t: "listen-invite", v: 1, secret });
      return true;
    });
  }

  /** Removes the friend's invite and returns its secret. */
  takeListenInvite(did: string): string | undefined {
    const invite = this.listenInvites.get(did);
    if (!invite) return undefined;
    this.listenInvites.delete(did);
    this.emit();
    return this.now() - invite.receivedAt < LISTEN_INVITE_LIFETIME_MS ? invite.secret : undefined;
  }

  command(command: FriendCommand): Promise<FriendReply> {
    return this.enqueue(async () => {
      if (this.stopped) return appErrorReply(undefined, "friendsConnectionStopped");
      try { return await this.execute(command); }
      catch { return appErrorReply(undefined, "friendsActionFailed"); }
    });
  }

  publish(rev: number, tracks: FriendTrack[]): void {
    if (!Number.isSafeInteger(rev) || rev < 0 || !Array.isArray(tracks)) return;
    this.published = { rev, tracks: fitFriendTracks(rev, tracks) };
    void this.enqueue(async () => {
      for (const room of this.rooms.values()) if (room.kind === "friend" && room.ready) await this.sendAuthenticated(room, { t: "rev", v: 1, rev });
    });
  }

  async clear(): Promise<void> {
    await this.enqueue(async () => {
      if (this.stopped) throw new AppError("friendsConnectionStopped");
      for (const friend of [...this.saved.friends]) await this.remove(friend.did, true);
      for (const invite of this.saved.invites) this.storage.removeItem(friendInviteDisplayKey(invite.id));
      this.saved = { friends: [], invites: [], outgoing: [], libraries: {}, removed: [] };
      this.pending = [];
      await this.syncRooms();
      this.persist();
    });
  }

  stop(): void {
    this.songSharing?.disconnect();
    this.stopped = true;
    clearInterval(this.timer);
    for (const retry of this.requestRetries.values()) clearTimeout(retry.timer);
    this.requestRetries.clear();
    this.received.length = 0;
    this.controls.clear();
    for (const room of this.rooms.values()) {
      try { this.close(room); }
      catch { /* Close the remaining rooms if transport teardown fails. */ }
    }
    this.rooms.clear();
    this.authenticated.clear();
    this.listenInvites.clear();
  }

  protected enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.serial.then(operation);
    this.serial = task.catch(() => {});
    return task;
  }

  protected async remove(did: string, sendBye: boolean): Promise<void> {
    this.songSharing?.disconnect(did);
    const friend = this.saved.friends.find(item => item.did === did);
    if (!friend) return;
    const room = this.rooms.get(await derivePairRoom(this.identity.did, did, friend.pairKey));
    if (sendBye && room) await this.sendAuthenticated(room, { t: "friend-bye", v: 1 });
    this.saved.friends = this.saved.friends.filter(item => item.did !== did);
    delete this.saved.libraries[did];
    this.listenInvites.delete(did);
    this.saved.outgoing = this.saved.outgoing.filter(item => item.invite.did !== did);
    if (!sendBye) this.saved.removed = [...this.saved.removed, { did, name: friend.name, at: this.now() }].slice(-50);
    this.requests.delete(did);
    this.awaiting.delete(did);
    await this.syncRooms();
  }

  protected requestLibrary(room: Room, from: string, did: string, rev: number | undefined): void {
    if (rev === undefined || this.saved.libraries[did]?.rev === rev) return;
    const last = this.requests.get(did);
    if (last !== undefined && this.now() - last < INTERVAL) return;
    this.requests.set(did, this.now());
    this.awaiting.set(did, rev);
    void this.send(room, from, { t: "lib-req", v: 1 });
  }

  protected async send(room: Room, to: string, message: FriendMessage): Promise<void> {
    if (!room.ready || this.stopped) return;
    const text = JSON.stringify(message);
    if (!decodeFriendMessage(text)) return;
    try {
      let payload = await signFriendFrame(this.identity, { room: room.id, from: this.peerId, to }, text, this.now());
      if (room.kind === "friend") {
        if (!room.key) return;
        payload = JSON.stringify({ t: "friend-sealed", v: 1, ...await sealFriendPayload(room.key, room.id, this.peerId, payload) });
        if (!decodeFriendMessage(payload)) return;
      }
      if (!room.ready || this.stopped) return;
      // Record the authenticated message type while retaining only encrypted wire size.
      recordWire(room.kind === "friend" ? "pair" : room.kind, to, "send", payload, undefined, message.t);
      this.node.sendMessage(to, payload, DELIVERY_RELIABLE, room.id);
    } catch (error) {
      networkDiagnostics.record("p2p", "warn", () => ({ event: "send-failed", room: room.kind === "friend" ? "pair" : room.kind, error }));
    }
  }

  protected async sendAuthenticated(room: Room, message: FriendMessage): Promise<void> {
    for (const [key, did] of this.authenticated) if (did === room.did && key.startsWith(`${room.id}\n`)) await this.send(room, key.slice(room.id.length + 1), message);
  }
}
