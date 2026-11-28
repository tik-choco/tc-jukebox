import type { DidIdentity } from "@tik-choco/mistseed/identity";
import { signPeerProof, verifyPeerProof } from "@tik-choco/mistseed/peer";
import type { PeerDidProof } from "@tik-choco/mistseed/peer";

export interface FriendKeyOffer { publicKey: string; proof: PeerDidProof }
export interface FriendSealed { iv: string; box: string }
export const MAX_FRIEND_PLAINTEXT_BYTES = 48_960;
const encoder = new TextEncoder();
const KEY_CONTEXT = "tc-jukebox/friend-key/v1/";

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decode(value: unknown, maxLength: number): Uint8Array<ArrayBuffer> | undefined {
  if (typeof value !== "string" || !value.length || value.length > maxLength || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  try {
    const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
    return encode(bytes) === value ? bytes : undefined;
  } catch { return undefined; }
}

function boundPart(value: string): boolean {
  return value.length > 0 && value.length <= 128 && !value.includes("\n");
}

function validExchangeKey(key: CryptoKey, type: "private" | "public"): boolean {
  const algorithm = key.algorithm as EcKeyAlgorithm;
  return key.type === type && algorithm.name === "ECDH" && algorithm.namedCurve === "P-256";
}

function validCipherKey(key: CryptoKey): boolean {
  const algorithm = key.algorithm as AesKeyAlgorithm;
  return key.type === "secret" && algorithm.name === "AES-GCM" && algorithm.length === 256;
}

async function offerContext(publicKey: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(publicKey)));
  return KEY_CONTEXT + Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function createFriendExchangeKey(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
}

export async function signFriendKeyOffer(identity: DidIdentity, keys: CryptoKeyPair,
  room: string, from: string): Promise<FriendKeyOffer> {
  if (!validExchangeKey(keys.publicKey, "public") || !validExchangeKey(keys.privateKey, "private") ||
    !boundPart(room) || !boundPart(from)) throw new Error("鍵交換情報が不正です");
  const publicKey = encode(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)));
  const proof = await signPeerProof(identity, { room, peerId: from, context: await offerContext(publicKey) });
  return { publicKey, proof };
}

export async function verifyFriendKeyOffer(offer: unknown, room: string, from: string,
  did: string): Promise<CryptoKey | undefined> {
  try {
    if (!offer || typeof offer !== "object" || !boundPart(room) || !boundPart(from)) return undefined;
    const value = offer as Record<string, unknown>;
    const bytes = decode(value.publicKey, 87);
    if (!bytes || bytes.length !== 65 || bytes[0] !== 4) return undefined;
    const publicKey = value.publicKey as string;
    const verified = await verifyPeerProof(value.proof, { room, peerId: from, contexts: [await offerContext(publicKey)] });
    if (verified?.did !== did) return undefined;
    return await crypto.subtle.importKey("raw", bytes, { name: "ECDH", namedCurve: "P-256" }, false, []);
  } catch { return undefined; }
}

export async function deriveFriendApprovalKey(ownPrivate: CryptoKey, peerPublic: CryptoKey,
  room: string): Promise<CryptoKey> {
  if (!validExchangeKey(ownPrivate, "private") || !validExchangeKey(peerPublic, "public") || !boundPart(room)) {
    throw new Error("鍵交換情報が不正です");
  }
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: peerPublic }, ownPrivate, 256));
  try {
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256",
      salt: encoder.encode(room), info: encoder.encode("tc-jukebox/friend-approval/v1") }, material,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } finally { shared.fill(0); }
}

export async function importFriendPairKey(pairKey: string): Promise<CryptoKey> {
  const bytes = decode(pairKey, 43);
  if (!bytes || bytes.length !== 32) throw new Error("フレンド鍵が不正です");
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

function associatedData(room: string, from: string): Uint8Array<ArrayBuffer> {
  if (!boundPart(room) || !boundPart(from)) throw new Error("暗号化情報が不正です");
  return encoder.encode(`tc-jukebox/friend-sealed/v1\n${room}\n${from}`);
}

export async function sealFriendPayload(key: CryptoKey, room: string, from: string,
  payload: string): Promise<FriendSealed> {
  const bytes = encoder.encode(payload);
  if (!validCipherKey(key) || bytes.length > MAX_FRIEND_PLAINTEXT_BYTES) throw new Error("暗号化情報が不正です");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const box = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: associatedData(room, from), tagLength: 128 }, key, bytes);
  return { iv: encode(iv), box: encode(new Uint8Array(box)) };
}

export async function openFriendPayload(key: CryptoKey, room: string, from: string,
  sealed: FriendSealed): Promise<string | undefined> {
  try {
    if (!validCipherKey(key) || !sealed || typeof sealed !== "object") return undefined;
    const iv = decode(sealed.iv, 16);
    const box = decode(sealed.box, Math.ceil((MAX_FRIEND_PLAINTEXT_BYTES + 16) * 4 / 3));
    if (!iv || iv.length !== 12 || !box || box.length < 16 || box.length > MAX_FRIEND_PLAINTEXT_BYTES + 16) return undefined;
    const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: associatedData(room, from), tagLength: 128 }, key, box);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch { return undefined; }
}
