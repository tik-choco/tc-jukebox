import type { Track } from "../core/types";
import { isAiSongTrack } from "./ai-songs";

export const TRACK_ORIGINS = ["youtube", "spotify", "ai"] as const;
export type TrackOrigin = typeof TRACK_ORIGINS[number];

export function normalizeMusicSearch(value: string): string {
  return value.normalize("NFKC").toLowerCase().normalize("NFD")
    .replace(/[\u30a1-\u30f6\u30fd-\u30fe]/g, kana => String.fromCharCode(kana.charCodeAt(0) - 0x60))
    .normalize("NFC").trim().replace(/\s+/g, " ");
}

export function trackOrigin(track: Track, source?: string): TrackOrigin | undefined {
  if (isAiSongTrack(track)) return "ai";
  if (source === "YouTube" || source === "YouTube Music") return "youtube";
  if (source === "Spotify") return "spotify";
  if (track.spotifyId || track.id.startsWith("sp:")) return "spotify";
  if (track.youtubeId || track.id.startsWith("yt:")) return "youtube";
}
