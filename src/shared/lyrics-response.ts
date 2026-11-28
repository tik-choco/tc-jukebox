import { normalizeTag } from "../core/features";
import { validLrc } from "./lrc";
import type { LyricsData } from "./lyrics-types";

export const MAX_LYRICS_LENGTH = 65_536;
export function validLyricsText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_LYRICS_LENGTH
    && new TextEncoder().encode(value).byteLength <= MAX_LYRICS_LENGTH;
}
export interface LyricsMatch extends LyricsData { trackName: string; artistName: string; duration: number }

/** Validate remote text before retaining it or giving it to the renderer. */
export function validateLyrics(value: unknown): LyricsMatch | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const item = value as Record<string, unknown>;
  if (typeof item.trackName !== "string" || typeof item.artistName !== "string"
    || item.trackName.length > 200 || item.artistName.length > 120
    || typeof item.duration !== "number" || !Number.isFinite(item.duration) || item.duration <= 0) return;
  const text: LyricsData = {};
  for (const key of ["syncedLyrics", "plainLyrics"] as const) {
    const value = item[key];
    if (value !== undefined && value !== null && !validLyricsText(value)) return;
    if (typeof value === "string" && value.trim()) text[key] = value;
  }
  if (text.syncedLyrics && !validLrc(text.syncedLyrics)) return;
  return { trackName: item.trackName, artistName: item.artistName, duration: item.duration, ...text };
}

export function closestLyrics(values: unknown, title: string, artist: string, duration: number): LyricsMatch | undefined {
  if (!Array.isArray(values) || values.length > 1000) return;
  const distance = (value: string, expected: string) => {
    const left = normalizeTag(value), right = normalizeTag(expected);
    if (left === right) return 0;
    if (left.includes(right) || right.includes(left)) return 1;
    return 2;
  };
  return values.map(validateLyrics).filter((item): item is LyricsMatch => !!item && Math.abs(item.duration - duration) <= 2)
    .sort((a, b) => (distance(a.trackName, title) + distance(a.artistName, artist))
      - (distance(b.trackName, title) + distance(b.artistName, artist)) || Math.abs(a.duration - duration) - Math.abs(b.duration - duration))[0];
}
