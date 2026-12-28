import type { RoomLease } from "@tik-choco/mistseed";
import type { DidSigner } from "@tik-choco/mistseed/identity";
import { isEd25519DidKey } from "@tik-choco/mistseed/identity";
import type { NodeTransport, RoomManager } from "./host";
import type { FriendState } from "../shared/friends";
import { friendInviteDisplayKey, MAX_FRIENDS } from "../shared/friends";
import { encodeInvite, parseInvite, validSecret, decodeFriendMessage } from "./friend-protocol";
import type { FriendInvite, FriendMessage } from "./friend-protocol";
import type { FriendPeerKeys } from "./friend-crypto";
import { FrameNonces } from "../core/signed-frame";
import type { SongSharing } from "./ai-song-sharing";

export const INTERVAL = 30_000;
const STORE_KEY = "tc-jukebox:friends:v1";
export type SavedFriend = {
  did: string; name: string; pairKey: string; addedAt: number;
  /** Method that protected `pairKey` in transit. Missing for P-256 alone. Once set, this DID may not go back to P-256. */
  kex?: string;
  /** Replaces a P-256 `pairKey` once the friend proves to have it. Until then both pair rooms stay open. */
  nextPairKey?: string;
};
export type SavedInvite = FriendInvite & { id: string; createdAt: number };
export type Outgoing = { invite: FriendInvite; name: string; priorPairKey?: string;
  /** Set once the inviter has answered with the hybrid method. */
  kex?: string; status: "pending" | "rejected" | "expired" | "failed" };
export type Pending = { id: string; did: string; name: string; receivedAt: number; room: string; from: string; keys: FriendPeerKeys; fingerprint: string };
export type VerifiedRequest = { did: string; keys: FriendPeerKeys };
export type RequestRetry = { acknowledged: boolean; nextAt: number; timer?: ReturnType<typeof setTimeout> };
/** `verified` is the fingerprint of the last request that passed verification. */
export type SenderWindow = { since: number; count: number; verified?: string };
export type Room = {
  id: string; kind: "invite" | "outgoing" | "friend"; did?: string; pairKey?: string; key?: CryptoKey; lease?: RoomLease;
  unsubscribe: () => void; ready: boolean; generation: number; arrivals: number[]; senders: Map<string, SenderWindow>;
  joinedAt: number; readyAt: number; retryAt: number; retries: number;
};
export type Received = { room: Room; generation: number; type: number; from: string; payload: unknown };
export type FriendRequest = Extract<FriendMessage, { t: "friend-req" }>;
export interface SavedState {
  friends: SavedFriend[];
  invites: SavedInvite[];
  outgoing: Outgoing[];
  libraries: FriendState["libraries"];
  removed: FriendState["removed"];
}

export abstract class FriendStore {
  protected songSharing?: SongSharing;
  /** Shared by all rooms and kept across reconnects, so that a recorded message never counts again. */
  protected readonly nonces = new FrameNonces();
  protected saved: SavedState = { friends: [], invites: [], outgoing: [], libraries: {}, removed: [] };
  protected pending: Pending[] = [];
  protected timer?: ReturnType<typeof setInterval>;
  protected stopped = false;

  constructor(protected readonly node: NodeTransport, protected readonly manager: RoomManager,
    protected readonly identity: DidSigner, protected readonly peerId: string,
    protected readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
    protected readonly changed: (state: FriendState) => void, protected readonly now = Date.now) {}

  abstract snapshot(): FriendState;
  protected abstract enqueue<T>(operation: () => Promise<T>): Promise<T>;
  protected abstract syncRooms(): Promise<void>;
  protected abstract pulse(): Promise<void>;

  protected async initialize(): Promise<void> {
    const raw = this.storage.getItem(STORE_KEY);
    let value: Partial<SavedState> | null = null;
    if (raw) {
      try { value = JSON.parse(raw); }
      catch { /* Corrupt private state never becomes network input. */ }
    }
    if (value) {
      this.saved.friends = Array.isArray(value.friends) ? value.friends.filter(friend => friend && friend.did !== this.identity.did && typeof friend.did === "string" && isEd25519DidKey(friend.did) && typeof friend.name === "string" && [...friend.name].length <= 40 && validSecret(friend.pairKey) && Number.isFinite(friend.addedAt)).slice(0, MAX_FRIENDS) : [];
      for (const friend of this.saved.friends) if (friend.nextPairKey !== undefined && !validSecret(friend.nextPairKey)) delete friend.nextPairKey;
      for (const stored of Array.isArray(value.invites) ? value.invites : []) {
        if (typeof stored?.id !== "string") continue;
        const invite = stored.did === this.identity.did && await parseInvite(encodeInvite(stored), this.now());
        if (invite && this.saved.invites.length < 50) this.saved.invites.push({ ...invite, id: stored.id, createdAt: stored.createdAt });
        else this.storage.removeItem(friendInviteDisplayKey(stored.id));
      }
      for (const item of Array.isArray(value.outgoing) ? value.outgoing : []) {
        if (!item?.invite || typeof item.name !== "string" || !["pending", "rejected", "expired", "failed"].includes(item.status)) continue;
        const invite = await parseInvite(encodeInvite(item.invite), this.now());
        if (invite && invite.did !== this.identity.did) this.saved.outgoing.push({ ...item, invite });
        if (this.saved.outgoing.length === 50) break;
      }
      for (const friend of this.saved.friends) {
        const library = value.libraries?.[friend.did];
        if (!library) continue;
        const decoded = decodeFriendMessage(JSON.stringify({ t: "lib", v: 1, rev: library.rev, tracks: library.tracks }));
        if (decoded?.t === "lib") this.saved.libraries[friend.did] = { rev: decoded.rev, tracks: decoded.tracks, receivedAt: Number.isFinite(library.receivedAt) ? library.receivedAt : 0 };
      }
      this.saved.removed = Array.isArray(value.removed) ? value.removed.filter(item => item && typeof item.did === "string" && typeof item.name === "string" && Number.isFinite(item.at)).slice(-50) : [];
    }
    await this.syncRooms();
    if (this.stopped) return;
    this.emit();
    this.timer = setInterval(() => { void this.enqueue(() => this.pulse()); }, 15_000);
  }

  protected saveFriend(friend: SavedFriend): void {
    this.saved.friends = [...this.saved.friends.filter(item => item.did !== friend.did), friend];
    this.saved.removed = this.saved.removed.filter(item => item.did !== friend.did);
  }

  protected emit(): void { this.changed(this.snapshot()); }

  protected persist(): void { this.storage.setItem(STORE_KEY, JSON.stringify(this.saved)); this.emit(); }
}
