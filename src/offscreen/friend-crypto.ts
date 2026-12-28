import { base64url, fromBase64url } from "@tik-choco/mistvault";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { AppError } from "../shared/app-error";

export interface FriendSealed { iv: string; box: string }
export const MAX_FRIEND_PLAINTEXT_BYTES = 48_960;
/**
 * Names the method and its version: P-256 ECDH and ML-KEM-768, combined with HKDF-SHA-256 for AES-256-GCM.
 * Any change to the inputs, their order or the algorithms needs a new name.
 */
export const FRIEND_KEX_SUITE = "tc-jukebox/friend-kex/p256-mlkem768/v1";
export const KEM_PUBLIC_KEY_BYTES = 1184;
export const KEM_CIPHERTEXT_BYTES = 1088;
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

/** The applicant keeps these for one invite room, in memory only. */
export interface FriendExchangeKeys { ecdh: CryptoKeyPair; kemSecret: Uint8Array; publicKey: string; kemPublic: string }
/** The applicant's keys from a signed request. Without `kemPublic` the applicant supports only P-256. */
export interface FriendPeerKeys { publicKey: string; kemPublic?: string }
export interface FriendExchangeParties { room: string; applicant: string; inviter: string }
interface HybridTranscript extends FriendExchangeParties {
  applicantPublic: string; applicantKem: string; inviterPublic: string; ciphertext: string;
}

export async function createFriendExchange(): Promise<FriendExchangeKeys> {
  const ecdh = await createFriendExchangeKey();
  const kem = ml_kem768.keygen();
  return { ecdh, kemSecret: kem.secretKey, publicKey: await exportFriendExchangeKey(ecdh.publicKey),
    kemPublic: base64url(new Uint8Array(kem.publicKey)) };
}

/** Both secrets enter the key derivation, so the key stays secret while either method holds. */
async function deriveHybridKey(ownPrivate: CryptoKey, peerPublic: CryptoKey, kemShared: Uint8Array,
  transcript: HybridTranscript): Promise<CryptoKey> {
  const { room, applicant, inviter, applicantPublic, applicantKem, inviterPublic, ciphertext } = transcript;
  if (!validExchangeKey(ownPrivate, "private") || !validExchangeKey(peerPublic, "public") || !boundPart(room) ||
    kemShared.length !== 32) throw new AppError("errFriendKeyExchangeInvalid");
  const ecdhShared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: peerPublic }, ownPrivate, 256));
  const secrets = new Uint8Array(64);
  secrets.set(ecdhShared);
  secrets.set(kemShared, 32);
  try {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(
      [FRIEND_KEX_SUITE, room, applicant, inviter, applicantPublic, applicantKem, inviterPublic, ciphertext]))));
    const material = await crypto.subtle.importKey("raw", secrets, "HKDF", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: encoder.encode(room),
      info: encoder.encode(`${FRIEND_KEX_SUITE}\n${base64url(digest)}`) }, material,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } finally { ecdhShared.fill(0); secrets.fill(0); }
}

/** The inviter's side. Returns undefined when one of the applicant's keys is invalid. */
export async function encapsulateFriendKey(peer: Required<FriendPeerKeys>, parties: FriendExchangeParties):
  Promise<{ key: CryptoKey; publicKey: string; kemCiphertext: string } | undefined> {
  const peerPublic = await importFriendExchangeKey(peer.publicKey);
  const kemPublic = decode(peer.kemPublic, 1579);
  if (!peerPublic || kemPublic?.length !== KEM_PUBLIC_KEY_BYTES) return undefined;
  let kem: ReturnType<typeof ml_kem768.encapsulate>;
  try { kem = ml_kem768.encapsulate(kemPublic); } catch { return undefined; }
  try {
    const own = await createFriendExchangeKey();
    const publicKey = await exportFriendExchangeKey(own.publicKey);
    const kemCiphertext = base64url(new Uint8Array(kem.cipherText));
    const key = await deriveHybridKey(own.privateKey, peerPublic, kem.sharedSecret, { ...parties,
      applicantPublic: peer.publicKey, applicantKem: peer.kemPublic, inviterPublic: publicKey, ciphertext: kemCiphertext });
    return { key, publicKey, kemCiphertext };
  } finally { kem.sharedSecret.fill(0); }
}

/** The applicant's side. A changed ciphertext yields another key, which then fails to open the payload. */
export async function decapsulateFriendKey(own: FriendExchangeKeys, reply: { publicKey: string; kemCiphertext: string },
  parties: FriendExchangeParties): Promise<CryptoKey | undefined> {
  const peerPublic = await importFriendExchangeKey(reply.publicKey);
  const ciphertext = decode(reply.kemCiphertext, 1451);
  if (!peerPublic || ciphertext?.length !== KEM_CIPHERTEXT_BYTES) return undefined;
  const kemShared = ml_kem768.decapsulate(ciphertext, own.kemSecret);
  try {
    return await deriveHybridKey(own.ecdh.privateKey, peerPublic, kemShared, { ...parties,
      applicantPublic: own.publicKey, applicantKem: own.kemPublic, inviterPublic: reply.publicKey, ciphertext: reply.kemCiphertext });
  } finally { kemShared.fill(0); }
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
