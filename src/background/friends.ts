import { sanitizeTrack, toWireTrack } from "../core/protocol";
import type { LibraryEntry } from "../core/types";
import { MAX_FRIEND_TRACKS } from "../shared/friends";
import type { FriendTrack } from "../shared/friends";
import { hasRestrictedSpotifyMetadata } from "../shared/spotify-metadata";

export function friendShare(library: readonly LibraryEntry[]): FriendTrack[] {
  const tracks: FriendTrack[] = [];
  for (const entry of [...library].sort((a, b) => Number(b.liked) - Number(a.liked) || b.plays - a.plays)) {
    if (entry.disliked || entry.friendHidden || entry.track.id.startsWith("ai:") || entry.track.localAudioId
      || hasRestrictedSpotifyMetadata(entry)) continue;
    const track = sanitizeTrack(toWireTrack(entry.track));
    if (!track) continue;
    const plays = Number.isSafeInteger(entry.plays) ? Math.max(0, entry.plays) : 0;
    tracks.push({ track, liked: entry.liked === true, plays });
    if (tracks.length === MAX_FRIEND_TRACKS) break;
  }
  return tracks;
}

