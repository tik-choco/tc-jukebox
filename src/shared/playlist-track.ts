import { fnv1a, normalizeTag } from "../core/features";
import { sanitizeTrack } from "../core/protocol";
import type { Track } from "../core/types";
import { AI_SONG_ID } from "./ai-songs";

export function externalTrackId(artist: string, title: string): string {
  const key = JSON.stringify([normalizeTag(artist), normalizeTag(title)]);
  return `ext:${fnv1a(key).toString(16)}`;
}

/** Copy trusted internal metadata into a canonical playlist snapshot. */
export function playlistTrackSnapshot(track: Track): Track {
  const localId = track.localAudioId;
  return { ...track, id: localId && AI_SONG_ID.test(localId) ? localId
    : sanitizeTrack(track)?.id ?? externalTrackId(track.artist, track.title) };
}
