import { validateAiAudio } from "../shared/ai-song-response";
import { decodeSongBytes, encodeSongBytes, SONG_MAX_BYTES, type SongOffer } from "./ai-song-wire";

export async function songHash(bytes: Uint8Array): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))), b => b.toString(16).padStart(2, "0")).join("");
}
export async function encryptSong(bytes: Uint8Array): Promise<{ key: string; box: Uint8Array<ArrayBuffer> }> {
  validateAiAudio(bytes);
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new Uint8Array(bytes)));
  const box = new Uint8Array(iv.length + encrypted.length);
  box.set(iv); box.set(encrypted, iv.length);
  return { key: encodeSongBytes(raw), box };
}
export async function decryptSong(offer: SongOffer, box: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (box.length !== offer.bytes + 28 || box.length > SONG_MAX_BYTES + 28) throw new Error("音声サイズが不正です");
  const key = await crypto.subtle.importKey("raw", decodeSongBytes(offer.key), "AES-GCM", false, ["decrypt"]);
  const bytes = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(box.subarray(0, 12)) }, key, new Uint8Array(box.subarray(12))));
  if (validateAiAudio(bytes) !== offer.mime || await songHash(bytes) !== offer.sha256) throw new Error("音声の検証に失敗しました");
  return bytes;
}
