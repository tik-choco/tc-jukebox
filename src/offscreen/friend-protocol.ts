import { base64url } from "@tik-choco/mistvault";
import { isEd25519DidKey, signStringWithDidIdentity, verifyStringWithDid } from "@tik-choco/mistseed/identity";
import type { DidSigner } from "@tik-choco/mistseed/identity";
import { decodeBase64url } from "../core/base64url";
import { sanitizeTrack, toWireTrack } from "../core/protocol";
import { MAX_FRAME_OVERHEAD_BYTES, parseFrame, signFrame, verifyFrame } from "../core/signed-frame";
import type { FrameReceiver, FrameResult, FrameRoute, SignedFrame } from "../core/signed-frame";
import { MAX_FRIEND_NAME, MAX_FRIEND_TRACKS } from "../shared/friends";
import { AppError } from "../shared/app-error";
import type { FriendTrack } from "../shared/friends";
import { FRIEND_KEX_SUITE, KEM_CIPHERTEXT_BYTES, KEM_PUBLIC_KEY_BYTES, MAX_FRIEND_PLAINTEXT_BYTES } from "./friend-crypto";
import type { FriendSealed } from "./friend-crypto";
import { parseSongMessage, type SongMessage } from "./ai-song-wire";

export const FRIEND_FRAME_TYPE = "tc-jukebox:friend";
export const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
export { MAX_FRIEND_TRACKS } from "../shared/friends";
// mistlib's reliable transport accepts a maximum 64 KiB message.
export const MAX_FRIEND_MESSAGE_BYTES = 65_536;
/** A signed message must fit into one sealed payload. */
export const MAX_FRIEND_TEXT_BYTES = MAX_FRIEND_PLAINTEXT_BYTES - MAX_FRAME_OVERHEAD_BYTES;
const INVITE_PREFIX = "tcjb://friend/v1/";
const encoder = new TextEncoder();

export interface FriendInvite { v: 1; did: string; name: string; secret: string; exp: number; sig: string }
/** Every message travels in a signed frame. In a pair room the frame is sealed, and "friend-sealed" carries it. */
export type FriendMessage =
  | SongMessage
  /** Versions without the hybrid method ignore `kex` and answer with version 1 of "friend-approved". */
  | { t: "friend-req"; v: 1; name: string; mac: string; publicKey: string; kex?: { suite: string; kemPublic: string } }
  | ({ t: "friend-approved"; v: 1; publicKey: string } & FriendSealed)
  | ({ t: "friend-approved"; v: 2; suite: string; publicKey: string; kemCiphertext: string } & FriendSealed)
  | ({ t: "friend-sealed"; v: 1 } & FriendSealed)
  | { t: "friend-ok"; v: 1; name: string; pairKey: string }
  | { t: "friend-no"; v: 1 }
  | { t: "friend-req-ack"; v: 1; state: "pending" }
  | { t: "friend-hello"; v: 1; rev?: number }
  | { t: "lib-req"; v: 1 }
  | { t: "lib"; v: 1; rev: number; tracks: FriendTrack[] }
  | { t: "rev"; v: 1; rev: number }
  /** Invites to the listen-together room that the authenticated sender hosts. */
  | { t: "listen-invite"; v: 1; secret: string }
  | { t: "friend-bye"; v: 1 };

export function validSecret(value: unknown): value is string {
  return typeof value === "string" && value.length === 43 && decodeBase64url(value)?.length === 32;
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

export async function createInvite(identity: DidSigner, name: string, now = Date.now()): Promise<FriendInvite> {
  if (!isEd25519DidKey(identity.did) || !validName(name) || !revision(now)) throw new AppError("errFriendInviteInvalidData");
  const invite = { v: 1 as const, did: identity.did, name: name.trim(), secret: randomSecret(), exp: now + INVITE_LIFETIME_MS };
  if (!revision(invite.exp)) throw new AppError("errFriendInviteInvalidData");
  return { ...invite, sig: await signStringWithDidIdentity(identity, await inviteSigningPayload(invite)) };
}

export function encodeInvite(invite: FriendInvite): string {
  return INVITE_PREFIX + base64url(encoder.encode(JSON.stringify({ v: 1, did: invite.did,
    name: invite.name, secret: invite.secret, exp: invite.exp, sig: invite.sig })));
}

export async function parseInvite(link: unknown, now = Date.now()): Promise<FriendInvite | undefined> {
  if (typeof link !== "string" || link.length > 2048 || !link.startsWith(INVITE_PREFIX)) return undefined;
  try {
    const bytes = decodeBase64url(link.slice(INVITE_PREFIX.length));
    if (!bytes) return undefined;
    const obj: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return undefined;
    const m = obj as Record<string, unknown>;
    if (Object.keys(m).sort().join(",") !== "did,exp,name,secret,sig,v" || m.v !== 1 ||
      typeof m.did !== "string" || m.did.length > 128 || !isEd25519DidKey(m.did) || !validName(m.name) ||
      !validSecret(m.secret) || !revision(m.exp) || m.exp <= now || m.exp > now + INVITE_LIFETIME_MS ||
      typeof m.sig !== "string" || m.sig.length !== 86 || decodeBase64url(m.sig)?.length !== 64) return undefined;
    const invite: FriendInvite = { v: 1, did: m.did, name: m.name, secret: m.secret, exp: m.exp, sig: m.sig };
    return await verifyStringWithDid(invite.did, await inviteSigningPayload(invite), invite.sig) ? invite : undefined;
  } catch { return undefined; }
}

async function hashRoom(prefix: string, payload: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(payload)));
  return prefix + Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

export function deriveInviteRoom(secret: string): Promise<string> {
  if (!validSecret(secret)) throw new AppError("errFriendInviteInvalidData");
  return hashRoom("tcjb-inv-", `tc-jukebox/invite/v1\n${secret}`);
}

export function derivePairRoom(a: string, b: string, pairKey: string): Promise<string> {
  if (!validSecret(pairKey) || !isEd25519DidKey(a) || !isEd25519DidKey(b) || a === b) throw new AppError("errFriendInvalidData");
  return hashRoom("tcjb-f-", `tc-jukebox/pair/v1\n${[a, b].sort().join("\n")}\n${pairKey}`);
}

export function signFriendFrame(identity: DidSigner, route: Omit<FrameRoute, "type">, text: string, now?: number): Promise<string> {
  return signFrame(identity, { ...route, type: FRIEND_FRAME_TYPE }, text, now);
}

export function parseFriendFrame(payload: unknown): SignedFrame | undefined {
  return parseFrame(payload, MAX_FRIEND_TEXT_BYTES);
}

export function verifyFriendFrame(frame: SignedFrame, receiver: Omit<FrameReceiver, "type">,
  authorize: (did: string) => boolean | Promise<boolean>): Promise<FrameResult> {
  return verifyFrame(frame, { ...receiver, type: FRIEND_FRAME_TYPE }, authorize);
}

function macPayload(did: string, room: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(`tc-jukebox/friend-req/v1\n${did}\n${room}`);
}

async function macKey(secret: string): Promise<CryptoKey> {
  const bytes = decodeBase64url(secret);
  if (!bytes || bytes.length !== 32) throw new AppError("errFriendInviteInvalidData");
  return crypto.subtle.importKey("raw", new Uint8Array(bytes), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function requestMac(secret: string, did: string, room: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.sign("HMAC", await macKey(secret), macPayload(did, room))));
}

export async function verifyRequestMac(secret: string, did: string, room: string, mac: unknown): Promise<boolean> {
  if (!validSecret(mac)) return false;
  try {
    return await crypto.subtle.verify("HMAC", await macKey(secret), new Uint8Array(decodeBase64url(mac)!), macPayload(did, room));
  } catch { return false; }
}

function parseLibraryTrack(value: unknown): FriendTrack | undefined {
  if (!value || typeof value !== "object") return undefined;
  const m = value as Record<string, unknown>;
  const track = sanitizeTrack(m.track);
  return track && typeof m.liked === "boolean" && revision(m.plays)
    ? { track: toWireTrack(track), liked: m.liked, plays: m.plays } : undefined;
}

function validPublicKey(value: unknown): value is string {
  const bytes = typeof value === "string" && value.length === 87 ? decodeBase64url(value) : undefined;
  return bytes?.length === 65 && bytes[0] === 4;
}

function validBytes(value: unknown, length: number): value is string {
  return typeof value === "string" && value.length === Math.ceil(length * 4 / 3) && decodeBase64url(value)?.length === length;
}

function parseKex(value: unknown): { suite: string; kemPublic: string } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const m = value as Record<string, unknown>;
  return m.suite === FRIEND_KEX_SUITE && validBytes(m.kemPublic, KEM_PUBLIC_KEY_BYTES)
    ? { suite: m.suite, kemPublic: m.kemPublic } : undefined;
}

function parseSealed(m: Record<string, unknown>): FriendSealed | undefined {
  const iv = typeof m.iv === "string" && m.iv.length === 16 ? decodeBase64url(m.iv) : undefined;
  const box = typeof m.box === "string" && m.box.length <= Math.ceil((MAX_FRIEND_PLAINTEXT_BYTES + 16) * 4 / 3)
    ? decodeBase64url(m.box) : undefined;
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
    if (m.t === "friend-approved" && m.v === 2) {
      const sealed = parseSealed(m);
      return sealed && m.suite === FRIEND_KEX_SUITE && validPublicKey(m.publicKey) && validBytes(m.kemCiphertext, KEM_CIPHERTEXT_BYTES)
        ? { t: m.t, v: 2, suite: m.suite, publicKey: m.publicKey, kemCiphertext: m.kemCiphertext, ...sealed } : undefined;
    }
    if (m.v !== 1) return undefined;
    switch (m.t) {
      case "friend-req": {
        // An offer that cannot be used rejects the request. Ignoring it would fall back to P-256 without notice.
        const kex = m.kex === undefined ? undefined : parseKex(m.kex);
        if (m.kex !== undefined && !kex) return undefined;
        return validName(m.name) && validSecret(m.mac) && validPublicKey(m.publicKey)
          ? { t: m.t, v: 1, name: m.name, mac: m.mac, publicKey: m.publicKey, ...(kex ? { kex } : {}) } : undefined;
      }
      case "friend-approved": {
        const sealed = parseSealed(m);
        return sealed && validPublicKey(m.publicKey) ? { t: m.t, v: 1, publicKey: m.publicKey, ...sealed } : undefined;
      }
      case "friend-sealed": {
        const sealed = parseSealed(m);
        return sealed ? { t: m.t, v: 1, ...sealed } : undefined;
      }
      case "friend-ok":
        return validName(m.name) && validSecret(m.pairKey) ? { t: m.t, v: 1, name: m.name, pairKey: m.pairKey } : undefined;
      case "friend-req-ack": return m.state === "pending" ? { t: m.t, v: 1, state: m.state } : undefined;
      case "friend-hello":
        if (m.rev !== undefined && !revision(m.rev)) return undefined;
        return { t: m.t, v: 1, ...(m.rev === undefined ? {} : { rev: m.rev as number }) };
      case "lib-req": case "friend-bye": case "friend-no": return { t: m.t, v: 1 };
      case "rev": return revision(m.rev) ? { t: m.t, v: 1, rev: m.rev } : undefined;
      case "listen-invite": return validSecret(m.secret) ? { t: m.t, v: 1, secret: m.secret } : undefined;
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
    if (bytes + extra > MAX_FRIEND_TEXT_BYTES) continue;
    result.push(track);
    bytes += extra;
  }
  return result;
}
