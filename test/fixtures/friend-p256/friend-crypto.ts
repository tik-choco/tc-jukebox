import { base64url, fromBase64url } from "@tik-choco/mistvault";
import { AppError } from "../../../src/shared/app-error";

export interface FriendSealed { iv: string; box: string }
export const MAX_FRIEND_PLAINTEXT_BYTES = 48_960;
const encoder = new TextEncoder();

function decode(value: unknown, maxLength: number): Uint8Array<ArrayBuffer> | undefined {
  if (typeof value !== "string" || value.length > maxLength) return undefined;
  try { return fromBase64url(value); } catch { return undefined; }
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

export function createFriendExchangeKey(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
}

/** The key travels inside a signed message, which binds it to the sender's DID, the room and both peers. */
export async function exportFriendExchangeKey(key: CryptoKey): Promise<string> {
  if (!validExchangeKey(key, "public")) throw new AppError("errFriendKeyExchangeInvalid");
  return base64url(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
}

export async function importFriendExchangeKey(publicKey: string): Promise<CryptoKey | undefined> {
  const bytes = decode(publicKey, 87);
  if (bytes?.length !== 65 || bytes[0] !== 4) return undefined;
  try { return await crypto.subtle.importKey("raw", bytes, { name: "ECDH", namedCurve: "P-256" }, false, []); }
  catch { return undefined; }
}

export async function deriveFriendApprovalKey(ownPrivate: CryptoKey, peerPublic: CryptoKey,
  room: string): Promise<CryptoKey> {
  if (!validExchangeKey(ownPrivate, "private") || !validExchangeKey(peerPublic, "public") || !boundPart(room)) {
    throw new AppError("errFriendKeyExchangeInvalid");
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
  if (!bytes || bytes.length !== 32) throw new AppError("errFriendKeyInvalid");
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

function associatedData(room: string, from: string): Uint8Array<ArrayBuffer> {
  if (!boundPart(room) || !boundPart(from)) throw new AppError("errFriendCryptoInvalid");
  return encoder.encode(`tc-jukebox/friend-sealed/v1\n${room}\n${from}`);
}

export async function sealFriendPayload(key: CryptoKey, room: string, from: string,
  payload: string): Promise<FriendSealed> {
  const bytes = encoder.encode(payload);
  if (!validCipherKey(key) || bytes.length > MAX_FRIEND_PLAINTEXT_BYTES) throw new AppError("errFriendCryptoInvalid");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const box = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: associatedData(room, from), tagLength: 128 }, key, bytes);
  return { iv: base64url(iv), box: base64url(new Uint8Array(box)) };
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
