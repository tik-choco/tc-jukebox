import { AI_SONG_ID, AI_SONG_MIMES, MAX_AI_SONG_BYTES } from "../shared/ai-songs";
import type { AiSongMime } from "../shared/ai-songs";

export const SONG_MAX_BYTES = MAX_AI_SONG_BYTES;
export const SONG_CHUNK_BYTES = 48 * 1024;
export const SONG_FRAGMENT_BYTES = SONG_CHUNK_BYTES / 2;
export interface SongOffer {
  id: string; title: string; mime: string; bytes: number; sha256: string; cid: string; key: string; revision: number;
}
export type SongMessage =
  | { t: "ai-song-ack"; v: 1; id: string; revision: number; status: "done" | "busy" | "failed" }
  | { t: "ai-song-offer"; v: 1; offer: SongOffer }
  | { t: "ai-song-fetch"; v: 1; id: string; offset: number }
  | { t: "ai-song-chunk"; v: 1; id: string; offset: number; data: string }
  | { t: "ai-song-revoke"; v: 1; id: string; revision: number };
export const validSongId = (id: unknown): id is string => typeof id === "string" && AI_SONG_ID.test(id);
export function encodeSongBytes(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
export function decodeSongBytes(value: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw new Error("音声データが不正です");
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}
export function parseSongMessage(m: Record<string, unknown>): SongMessage | undefined {
  if (m.v !== 1) return;
  if (m.t === "ai-song-offer") {
    if (!m.offer || typeof m.offer !== "object") return;
    const o = m.offer as Record<string, unknown>;
    if (!Number.isSafeInteger(o.revision) || (o.revision as number) < 1 || !validSongId(o.id) || typeof o.sha256 !== "string" || o.id !== `ai:${o.sha256}` ||
      typeof o.title !== "string" || !o.title.trim() || o.title.length > 80 ||
      !AI_SONG_MIMES.includes(o.mime as AiSongMime) ||
      !Number.isSafeInteger(o.bytes) || (o.bytes as number) < 1 || (o.bytes as number) > SONG_MAX_BYTES ||
      typeof o.cid !== "string" || o.cid.length > 256 || typeof o.key !== "string" || o.key.length !== 44) return;
    try { if (decodeSongBytes(o.key).length !== 32) return; } catch { return; }
    return { t: m.t, v: 1, offer: { id: o.id, title: o.title, mime: o.mime as string, bytes: o.bytes as number, sha256: o.sha256, cid: o.cid, key: o.key, revision: o.revision as number } };
  }
  if (!validSongId(m.id)) return;
  if (m.t === "ai-song-ack") return Number.isSafeInteger(m.revision) && (m.revision as number) >= 1 &&
    (m.status === "done" || m.status === "busy" || m.status === "failed") ? { t: m.t, v: 1, id: m.id, revision: m.revision as number, status: m.status } : undefined;
  if (m.t === "ai-song-revoke") return Number.isSafeInteger(m.revision) && (m.revision as number) >= 1 ? { t: m.t, v: 1, id: m.id, revision: m.revision as number } : undefined;
  if (!Number.isSafeInteger(m.offset) || (m.offset as number) < 0 || (m.offset as number) > SONG_MAX_BYTES + 28 || (m.offset as number) % SONG_FRAGMENT_BYTES) return;
  if (m.t === "ai-song-fetch") return { t: m.t, v: 1, id: m.id, offset: m.offset as number };
  if (m.t === "ai-song-chunk" && typeof m.data === "string" && m.data.length <= SONG_FRAGMENT_BYTES * 4 / 3) {
    try { if (!decodeSongBytes(m.data).length) return; } catch { return; }
    return { t: m.t, v: 1, id: m.id, offset: m.offset as number, data: m.data };
  }
}
