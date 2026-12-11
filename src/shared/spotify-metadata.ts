import type { LibraryEntry } from "../core/types";

/**
 * Whether an entry carries Spotify-derived metadata (title, artist, tags). Any Spotify provenance keeps it off AI requests and sharing.
 * Attaching a YouTube link to such a row does not clear it: the row still holds the Spotify metadata.
 */
export function hasRestrictedSpotifyMetadata({ track, aliasKeys, source }: LibraryEntry): boolean {
  return track.id.startsWith("sp:") || Boolean(track.spotifyId)
    || Boolean(aliasKeys?.some(key => key.startsWith("sp:"))) || source === "Spotify";
}
