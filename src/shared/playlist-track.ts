import { fnv1a, normalizeTag } from "../core/features";
import { sanitizeTrack } from "../core/protocol";
import type { Track } from "../core/types";

export function externalTrackId(artist: string, title: string): string {
  const key = JSON.stringify([normalizeTag(artist), normalizeTag(title)]);
  return `ext:${fnv1a(key).toString(16)}`;
}

/** Copy trusted internal metadata into a canonical playlist snapshot. */
export function playlistTrackSnapshot(track: Track): Track {
  return { ...track, id: sanitizeTrack(track)?.id ?? externalTrackId(track.artist, track.title) };
}
