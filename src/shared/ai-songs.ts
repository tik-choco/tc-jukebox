import { AppError } from "./app-error";
import { shortDid } from "./friends";
import { localizedMessage as t } from "./localized-message";
import type { Track } from "../core/types";

export const MAX_AI_SONG_BYTES = 32 * 1024 * 1024;
export const MAX_GLOBAL_AI_SONG_BYTES = 12 * 1024 * 1024;
export const AI_SONG_LABEL = "AI で作った曲";
export const AI_SONG_ID = /^ai:[a-f0-9]{64}$/;
export const AI_SONG_MIMES = ["audio/mpeg", "audio/wav", "audio/ogg", "audio/flac", "audio/mp4"] as const;
export type AiSongMime = typeof AI_SONG_MIMES[number];
export type AiSongVisibility = "private" | "friends";

export interface AiSong {
  id: string;
  title: string;
  prompt: string;
  model: string;
  mime: AiSongMime;
  bytes: number;
  durationSec?: number;
  partId: string;
  createdAt: number;
  updatedAt: number;
  visibility: AiSongVisibility;
  globalShare?: true;
  source?: { did: string; name: string; id: string; title?: string };
}

export interface AiSongs {
  items: Record<string, AiSong>;
  deleted: Record<string, number>;
}

export type AiSongBackup = Record<string, { updatedAt: number; status: "synced" | "too-large" }>;

export function emptyAiSongs(): AiSongs {
  return { items: {}, deleted: {} };
}

function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}

function timestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function parseAiSong(value: unknown, key: string): AiSong | undefined {
  const song = object(value);
  if (!song) return;
  const { id, title, prompt, model, mime, bytes, durationSec, partId, createdAt, updatedAt, visibility, globalShare, source } = song;
  if (typeof id !== "string" || id !== key || !AI_SONG_ID.test(id) || partId !== `f:${id.slice(3)}`
    || typeof title !== "string" || !title.trim() || title.length > 80
    || typeof prompt !== "string" || prompt.length > 500 || typeof model !== "string" || model.length > 200
    || !AI_SONG_MIMES.includes(mime as AiSongMime) || !timestamp(bytes) || !bytes || bytes > MAX_AI_SONG_BYTES
    || !timestamp(createdAt) || !timestamp(updatedAt) || updatedAt < createdAt
    || (durationSec !== undefined && (typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec <= 0 || durationSec >= 36_000))
    || (visibility !== undefined && visibility !== "private" && visibility !== "friends")
    || (globalShare !== undefined && globalShare !== true)) return;
  const origin = object(source);
  let received: AiSong["source"];
  if (source !== undefined) {
    if (!origin || typeof origin.did !== "string" || !/^did:key:z[1-9A-HJ-NP-Za-km-z]{20,100}$/.test(origin.did)
      || typeof origin.name !== "string" || origin.name.length > 80 || origin.id !== id
      || (origin.title !== undefined && (typeof origin.title !== "string" || origin.title.length > 80))) return;
    received = { did: origin.did, name: origin.name, id, ...(origin.title === undefined ? {} : { title: origin.title }) };
  }
  return { id, title, prompt, model, mime: mime as AiSongMime, bytes, partId, createdAt, updatedAt,
    visibility: !received && visibility === "friends" ? "friends" : "private",
    ...(!received && globalShare === true ? { globalShare: true as const } : {}),
    ...(durationSec === undefined ? {} : { durationSec }), ...(received ? { source: received } : {}) };
}

export function readAiSongs(value: unknown, strict = false): AiSongs {
  if (value === undefined) return emptyAiSongs();
  const store = object(value);
  const items = object(store?.items);
  const deleted = object(store?.deleted);
  const result = emptyAiSongs();
  if (!items || !deleted) {
    if (strict) throw new AppError("errAiSongsVaultFormat");
    return result;
  }
  for (const [id, time] of Object.entries(deleted)) {
    if (AI_SONG_ID.test(id) && timestamp(time)) result.deleted[id] = time;
    else if (strict) throw new AppError("errAiSongsDeletedFormat");
  }
  for (const [id, value] of Object.entries(items)) {
    const song = parseAiSong(value, id);
    if (!song && strict) throw new AppError("errAiSongsItemFormat");
    if (song && song.updatedAt > (result.deleted[id] ?? -1)) {
      result.items[id] = song;
      delete result.deleted[id];
    }
  }
  return result;
}

export function aiSongTrack(song: AiSong): Track {
  return {
    id: song.id, localAudioId: song.id, title: song.title, tags: [],
    artist: song.source ? song.source.name.trim() || shortDid(song.source.did) : "",
    ...(song.durationSec === undefined ? {} : { durationSec: song.durationSec }),
  };
}

export function playerTrackArtist(track: Pick<Track, "artist" | "localAudioId">): string {
  if (!track.localAudioId) return track.artist;
  if (!track.artist || track.artist === AI_SONG_LABEL) return t("dashboardAiTrack");
  const friend = /^フレンドの AI 曲 \((.*)さん\)$/.exec(track.artist);
  if (friend) return friend[1].trim() ? t("aiSongsRowFriendSAITrack1", friend[1]) : t("aiSongsRowFriendSAITrackUnnamed");
  return t("aiSongsRowFriendSAITrack1", track.artist);
}

export function isAiSongTrack(track: Pick<Track, "id" | "localAudioId">): boolean {
  return track.localAudioId !== undefined || AI_SONG_ID.test(track.id);
}

export function publicMusicLibrary<T extends { track: Pick<Track, "id" | "localAudioId"> }>(library: readonly T[]): T[] {
  return library.filter(entry => !isAiSongTrack(entry.track));
}
