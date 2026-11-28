import { AI_SONG_MIMES, type AiSongMime } from "../shared/ai-songs";
import { decodeSongBytes, SONG_FRAGMENT_BYTES } from "./ai-song-wire";

import { MAX_GLOBAL_AI_SONG_BYTES } from "../shared/global-ai";
export { MAX_GLOBAL_AI_SONG_BYTES } from "../shared/global-ai";
export type { GlobalAiOffer } from "../shared/global-ai";
import { GLOBAL_AI_ID } from "../shared/global-ai";
export { GLOBAL_AI_ID } from "../shared/global-ai";
export interface GlobalAiWireSong { gid: string; title: string; mime: AiSongMime; bytes: number; durationSec?: number }
export type GlobalAiMessage =
  | { t: "gai-list-req" }
  | { t: "gai-list"; rev: number; songs: GlobalAiWireSong[] }
  | { t: "gai-fetch"; gid: string; offset: number }
  | { t: "gai-chunk"; gid: string; offset: number; data: string };

export const cleanGlobalTitle = (title: string): string => title.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 80).trim();
const object = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key));

export function globalAiEnvelope(payload: unknown): Record<string, unknown> | undefined {
  try {
    if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) {
      if (payload.byteLength > 65_536) return;
      payload = new TextDecoder().decode(payload);
    }
    if (typeof payload === "string") {
      if (payload.length > 65_536 || new TextEncoder().encode(payload).length > 65_536) return;
      payload = JSON.parse(payload);
    }
    const message = object(payload);
    if (typeof message?.t === "string" && message.t.startsWith("gai-")) return message;
  } catch { return; }
}

export function parseGlobalAiMessage(payload: unknown): GlobalAiMessage | undefined {
  const m = globalAiEnvelope(payload);
  if (!m) return;
  if (m.t === "gai-list-req") return only(m, ["t"]) ? { t: m.t } : undefined;
  if (m.t === "gai-list") {
    if (!only(m, ["t", "rev", "songs"]) || !Number.isSafeInteger(m.rev) || (m.rev as number) < 0 || !Array.isArray(m.songs) || m.songs.length > 8) return;
    const songs: GlobalAiWireSong[] = [];
    for (const raw of m.songs) {
      const s = object(raw);
      if (!s || !only(s, ["gid", "title", "mime", "bytes", "durationSec"]) || typeof s.gid !== "string" || !GLOBAL_AI_ID.test(s.gid)
        || songs.some(song => song.gid === s.gid) || typeof s.title !== "string" || s.title.length > 80 || !s.title.trim() || cleanGlobalTitle(s.title) !== s.title
        || !AI_SONG_MIMES.includes(s.mime as AiSongMime) || !Number.isSafeInteger(s.bytes) || (s.bytes as number) < 1 || (s.bytes as number) > MAX_GLOBAL_AI_SONG_BYTES
        || (s.durationSec !== undefined && (typeof s.durationSec !== "number" || !Number.isFinite(s.durationSec) || s.durationSec <= 0 || s.durationSec >= 36_000))) return;
      songs.push({ gid: s.gid, title: s.title, mime: s.mime as AiSongMime, bytes: s.bytes as number,
        ...(s.durationSec === undefined ? {} : { durationSec: s.durationSec as number }) });
    }
    return { t: m.t, rev: m.rev as number, songs };
  }
  if (typeof m.gid !== "string" || !GLOBAL_AI_ID.test(m.gid) || !Number.isSafeInteger(m.offset) || (m.offset as number) < 0
    || (m.offset as number) >= MAX_GLOBAL_AI_SONG_BYTES || (m.offset as number) % SONG_FRAGMENT_BYTES) return;
  if (m.t === "gai-fetch" && only(m, ["t", "gid", "offset"])) return { t: m.t, gid: m.gid, offset: m.offset as number };
  if (m.t === "gai-chunk" && only(m, ["t", "gid", "offset", "data"]) && typeof m.data === "string" && m.data.length > 0 && m.data.length <= SONG_FRAGMENT_BYTES * 4 / 3) {
    try {
      const bytes = decodeSongBytes(m.data);
      if (!bytes.length || btoa(String.fromCharCode(...bytes)) !== m.data) return;
      return { t: m.t, gid: m.gid, offset: m.offset as number, data: m.data };
    } catch { return; }
  }
}
