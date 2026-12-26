import { parseSpotifyUrl } from "./spotify-url";
import { parseYouTubeUrl } from "./youtube";

/** Only a visible YouTube page may resume its own media. */
export function requiresVisiblePage(site: string): boolean {
  return site === "YouTube" || site === "YouTube Music";
}

/** Browser-local media association (including YouTube Music and Shorts).
 *  This is not a playlist/import ID and is never sent in np-* messages. */
export function pagePlaybackVideoKey(url: string | undefined): string | null {
  if (!url || !URL.canParse(url)) return null;
  const page = new URL(url);
  if (page.hostname !== "www.youtube.com" && page.hostname !== "music.youtube.com") return null;
  const id = parseYouTubeUrl(url);
  return id ? `yt:${id}` : null;
}

export function playlistPageTrackId(url: string | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return;
  const spotify = parseSpotifyUrl(url);
  if (spotify?.type === "track") return `sp:${spotify.id}`;
  const page = new URL(url);
  if (page.hostname !== "www.youtube.com" || page.pathname !== "/watch") return;
  const videoId = parseYouTubeUrl(url);
  if (videoId) return `yt:${videoId}`;
}
