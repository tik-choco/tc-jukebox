import { isEd25519DidKey, signStringWithDidIdentity, verifyStringWithDid } from "@tik-choco/mistseed/identity";
import type { DidIdentity } from "@tik-choco/mistseed/identity";
import { parseWireDelegation, signPeerProof, verifyPeerProof } from "@tik-choco/mistseed/peer";
import type { PeerDidProof } from "@tik-choco/mistseed/peer";
import { sanitizeTrack, toWireTrack } from "../core/protocol";
import { MAX_FRIEND_NAME, MAX_FRIEND_TRACKS } from "../shared/friends";
import type { FriendTrack } from "../shared/friends";
import { MAX_FRIEND_PLAINTEXT_BYTES } from "./friend-crypto";
import type { FriendKeyOffer, FriendSealed } from "./friend-crypto";
import { parseSongMessage, type SongMessage } from "./ai-song-wire";

export const FRIEND_CONTEXT = "tc-jukebox/friend/v1";
export const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
export { MAX_FRIEND_TRACKS } from "../shared/friends";
// mistlib's reliable transport accepts a maximum 64 KiB message.
export const MAX_FRIEND_MESSAGE_BYTES = 65_536;
const INVITE_PREFIX = "tcjb://friend/v1/";
const encoder = new TextEncoder();

export interface FriendInvite { v: 1; did: string; name: string; secret: string; exp: number; sig: string }
export type FriendMessage =
  | SongMessage
  | { t: "friend-req"; v: 1; name: string; proof: PeerDidProof; mac: string; keyOffer?: FriendKeyOffer }
  | ({ t: "friend-approved"; v: 1; keyOffer: FriendKeyOffer } & FriendSealed)
  | ({ t: "friend-sealed"; v: 1 } & FriendSealed)
  | { t: "friend-ok"; v: 1; name: string; proof: PeerDidProof; pairKey: string }
  | { t: "friend-no"; v: 1; proof: PeerDidProof }
  | { t: "friend-req-ack"; v: 1; state: "pending"; proof: PeerDidProof }
  | { t: "friend-hello"; v: 1; proof: PeerDidProof; rev?: number }
  | { t: "lib-req"; v: 1 }
  | { t: "lib"; v: 1; rev: number; tracks: FriendTrack[] }
  | { t: "rev"; v: 1; rev: number }
  | { t: "friend-bye"; v: 1 };

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(value: unknown): Uint8Array | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  try {
    const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(raw, (char) => char.charCodeAt(0));
    return base64url(bytes) === value ? bytes : undefined;
  } catch { return undefined; }
}

export function validSecret(value: unknown): value is string {
  return typeof value === "string" && value.length === 43 && fromBase64url(value)?.length === 32;
}

export function randomSecret(): string { return base64url(crypto.getRandomValues(new Uint8Array(32))); }

function validName(value: unknown): value is string {
  return typeof value === "string" && [...value].length <= MAX_FRIEND_NAME && value.trim().length > 0;
}

function revision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

async function inviteSigningPayload(invite: Pick<FriendInvite, "did" | "name" | "secret" | "exp">): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(invite.secret)));
  const secretHash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  return `tc-jukebox/invite/v1\n${invite.did}\n${invite.name}\n${invite.exp}\n${secretHash}`;
}

export async function createInvite(identity: DidIdentity, name: string, now = Date.now()): Promise<FriendInvite> {
  if (!isEd25519DidKey(identity.did) || !validName(name) || !revision(now)) throw new Error("招待情報が不正です");
  const invite = { v: 1 as const, did: identity.did, name: name.trim(), secret: randomSecret(), exp: now + INVITE_LIFETIME_MS };
  if (!revision(invite.exp)) throw new Error("招待情報が不正です");
  return { ...invite, sig: await signStringWithDidIdentity(identity, await inviteSigningPayload(invite)) };
}

export function encodeInvite(invite: FriendInvite): string {
  return INVITE_PREFIX + base64url(encoder.encode(JSON.stringify({ v: 1, did: invite.did,
    name: invite.name, secret: invite.secret, exp: invite.exp, sig: invite.sig })));
}

export async function parseInvite(link: unknown, now = Date.now()): Promise<FriendInvite | undefined> {
  if (typeof link !== "string" || link.length > 2048 || !link.startsWith(INVITE_PREFIX)) return undefined;
  try {
    const bytes = fromBase64url(link.slice(INVITE_PREFIX.length));
    if (!bytes) return undefined;
    const obj: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return undefined;
    const m = obj as Record<string, unknown>;
    if (Object.keys(m).sort().join(",") !== "did,exp,name,secret,sig,v" || m.v !== 1 ||
      typeof m.did !== "string" || m.did.length > 128 || !isEd25519DidKey(m.did) || !validName(m.name) ||
      !validSecret(m.secret) || !revision(m.exp) || m.exp <= now || m.exp > now + INVITE_LIFETIME_MS ||
      typeof m.sig !== "string" || m.sig.length !== 86 || fromBase64url(m.sig)?.length !== 64) return undefined;
    const invite: FriendInvite = { v: 1, did: m.did, name: m.name, secret: m.secret, exp: m.exp, sig: m.sig };
    return await verifyStringWithDid(invite.did, await inviteSigningPayload(invite), invite.sig) ? invite : undefined;
  } catch { return undefined; }
}

async function hashRoom(prefix: string, payload: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(payload)));
  return prefix + Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

export function deriveInviteRoom(secret: string): Promise<string> {
  if (!validSecret(secret)) throw new Error("招待情報が不正です");
  return hashRoom("tcjb-inv-", `tc-jukebox/invite/v1\n${secret}`);
}

export function derivePairRoom(a: string, b: string, pairKey: string): Promise<string> {
  if (!validSecret(pairKey) || !isEd25519DidKey(a) || !isEd25519DidKey(b) || a === b) throw new Error("フレンド情報が不正です");
  return hashRoom("tcjb-f-", `tc-jukebox/pair/v1\n${[a, b].sort().join("\n")}\n${pairKey}`);
}

export function signFriendProof(identity: DidIdentity, room: string, peerId: string): Promise<PeerDidProof> {
  return signPeerProof(identity, { room, peerId, context: FRIEND_CONTEXT });
}

export async function verifyFriendProof(proof: unknown, room: string, from: string, selfDid?: string): Promise<string | undefined> {
  const verified = await verifyPeerProof(proof, { room, peerId: from, contexts: [FRIEND_CONTEXT] });
  return verified && verified.did !== selfDid ? verified.did : undefined;
}

function macPayload(did: string, room: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(`tc-jukebox/friend-req/v1\n${did}\n${room}`);
}

async function macKey(secret: string): Promise<CryptoKey> {
  const bytes = fromBase64url(secret);
  if (!bytes || bytes.length !== 32) throw new Error("招待情報が不正です");
  return crypto.subtle.importKey("raw", new Uint8Array(bytes), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function requestMac(secret: string, did: string, room: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.sign("HMAC", await macKey(secret), macPayload(did, room))));
}

export async function verifyRequestMac(secret: string, did: string, room: string, mac: unknown): Promise<boolean> {
  if (!validSecret(mac)) return false;
  try {
    return await crypto.subtle.verify("HMAC", await macKey(secret), new Uint8Array(fromBase64url(mac)!), macPayload(did, room));
  } catch { return false; }
}

export async function verifyFriendRequest(message: Extract<FriendMessage, { t: "friend-req" }>, secret: string,
  room: string, from: string, selfDid: string): Promise<string | undefined> {
  const did = await verifyFriendProof(message.proof, room, from, selfDid);
  return did && await verifyRequestMac(secret, did, room, message.mac) ? did : undefined;
}

function parseProof(value: unknown): PeerDidProof | undefined {
  if (!value || typeof value !== "object") return undefined;
  const m = value as Record<string, unknown>;
  if (typeof m.did !== "string" || m.did.length > 128 || !isEd25519DidKey(m.did) ||
    typeof m.didSig !== "string" || m.didSig.length !== 86 || !fromBase64url(m.didSig)) return undefined;
  const delegation = m.delegation === undefined ? undefined : parseWireDelegation(m.delegation);
  if (m.delegation !== undefined && !delegation) return undefined;
  return { did: m.did, didSig: m.didSig, ...(delegation ? { delegation } : {}) };
}

function parseLibraryTrack(value: unknown): FriendTrack | undefined {
  if (!value || typeof value !== "object") return undefined;
  const m = value as Record<string, unknown>;
  const track = sanitizeTrack(m.track);
  return track && typeof m.liked === "boolean" && revision(m.plays)
    ? { track: toWireTrack(track), liked: m.liked, plays: m.plays } : undefined;
}

function parseKeyOffer(value: unknown): FriendKeyOffer | undefined {
  if (!value || typeof value !== "object") return undefined;
  const m = value as Record<string, unknown>;
  const proof = parseProof(m.proof);
  const publicKey = typeof m.publicKey === "string" && m.publicKey.length === 87 ? fromBase64url(m.publicKey) : undefined;
  return proof && publicKey?.length === 65 && publicKey[0] === 4
    ? { proof, publicKey: m.publicKey as string } : undefined;
}

function parseSealed(m: Record<string, unknown>): FriendSealed | undefined {
  const iv = typeof m.iv === "string" && m.iv.length === 16 ? fromBase64url(m.iv) : undefined;
  const box = typeof m.box === "string" && m.box.length <= Math.ceil((MAX_FRIEND_PLAINTEXT_BYTES + 16) * 4 / 3)
    ? fromBase64url(m.box) : undefined;
  return iv?.length === 12 && box && box.length >= 16 && box.length <= MAX_FRIEND_PLAINTEXT_BYTES + 16
    ? { iv: m.iv as string, box: m.box as string } : undefined;
}

/** Every private-room message passes this byte limit and type boundary before dispatch. */
export function decodeFriendMessage(payload: unknown): FriendMessage | undefined {
  try {
    let raw: string;
    if (typeof payload === "string") raw = payload;
    else if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) {
      if (payload.byteLength > MAX_FRIEND_MESSAGE_BYTES) return undefined;
      raw = new TextDecoder("utf-8", { fatal: true }).decode(payload);
    } else raw = JSON.stringify(payload);
    if (!raw || raw.length > MAX_FRIEND_MESSAGE_BYTES || encoder.encode(raw).length > MAX_FRIEND_MESSAGE_BYTES) return undefined;
    const obj: unknown = JSON.parse(raw);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return undefined;
    const m = obj as Record<string, unknown>;
    if (m.v !== 1) return undefined;
    switch (m.t) {
      case "friend-req": {
        const proof = parseProof(m.proof);
        const keyOffer = m.keyOffer === undefined ? undefined : parseKeyOffer(m.keyOffer);
        if (m.keyOffer !== undefined && !keyOffer) return undefined;
        return proof && validName(m.name) && validSecret(m.mac)
          ? { t: m.t, v: 1, proof, name: m.name, mac: m.mac, ...(keyOffer ? { keyOffer } : {}) } : undefined;
      }
      case "friend-approved": {
        const keyOffer = parseKeyOffer(m.keyOffer);
        const sealed = parseSealed(m);
        return keyOffer && sealed ? { t: m.t, v: 1, keyOffer, ...sealed } : undefined;
      }
      case "friend-sealed": {
        const sealed = parseSealed(m);
        return sealed ? { t: m.t, v: 1, ...sealed } : undefined;
      }
      case "friend-ok": {
        const proof = parseProof(m.proof);
        return proof && validName(m.name) && validSecret(m.pairKey) ? { t: m.t, v: 1, proof, name: m.name, pairKey: m.pairKey } : undefined;
      }
      case "friend-no": {
        const proof = parseProof(m.proof);
        return proof ? { t: m.t, v: 1, proof } : undefined;
      }
      case "friend-req-ack": {
        const proof = parseProof(m.proof);
        return proof && m.state === "pending" ? { t: m.t, v: 1, state: m.state, proof } : undefined;
      }
      case "friend-hello": {
        const proof = parseProof(m.proof);
        if (!proof || (m.rev !== undefined && !revision(m.rev))) return undefined;
        return { t: m.t, v: 1, proof, ...(m.rev === undefined ? {} : { rev: m.rev as number }) };
      }
      case "lib-req": case "friend-bye": return { t: m.t, v: 1 };
      case "rev": return revision(m.rev) ? { t: m.t, v: 1, rev: m.rev } : undefined;
      case "lib": {
        if (!revision(m.rev) || !Array.isArray(m.tracks) || m.tracks.length > MAX_FRIEND_TRACKS) return undefined;
        const tracks = m.tracks.map(parseLibraryTrack);
        if (tracks.some((track) => !track)) return undefined;
        return { t: m.t, v: 1, rev: m.rev, tracks: tracks as FriendTrack[] };
      }
      default: return parseSongMessage(m);
    }
  } catch { return undefined; }
}

export function fitFriendTracks(rev: number, tracks: FriendTrack[]): FriendTrack[] {
  const result: FriendTrack[] = [];
  let bytes = encoder.encode(JSON.stringify({ t: "lib", v: 1, rev, tracks: [] })).length;
  for (const item of tracks) {
    if (result.length === MAX_FRIEND_TRACKS) break;
    const track = parseLibraryTrack(item);
    if (!track) continue;
    const extra = encoder.encode(JSON.stringify(track)).length + (result.length ? 1 : 0);
    if (bytes + extra > MAX_FRIEND_PLAINTEXT_BYTES) continue;
    result.push(track);
    bytes += extra;
  }
  return result;
}
