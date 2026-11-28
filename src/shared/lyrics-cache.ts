import type { LyricsResult } from "./lyrics-types";
import { validLyricsText } from "./lyrics-response";

export const LYRICS_TTL = 30 * 24 * 60 * 60 * 1000;
export interface LyricsCacheEntry { at: number; result: LyricsResult }
export type LyricsCache = Record<string, LyricsCacheEntry>;
export function pruneLyricsCache(raw: unknown, now: number): LyricsCache {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: LyricsCache = {};
  let size = 0;
  const entries = Object.entries(raw as LyricsCache).filter(([, value]) => value && Number.isFinite(value.at)
    && value.at <= now && now - value.at < LYRICS_TTL).sort(([, a], [, b]) => b.at - a.at);
  for (const [key, value] of entries) {
    if (!value.result || !["ready", "not-found"].includes(value.result.status)) continue;
    const lyrics = value.result.lyrics;
    if (lyrics && [lyrics.syncedLyrics, lyrics.plainLyrics].some(text => text !== undefined
      && !validLyricsText(text))) continue;
    const bytes = JSON.stringify([key, value]).length * 2;
    if (size + bytes > 3_000_000) continue;
    result[key] = value;
    size += bytes;
    if (Object.keys(result).length === 200) break;
  }
  return result;
}
