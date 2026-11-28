import { parseSpotifyUrl } from "./spotify-embed";
import { parseYouTubeUrl } from "./youtube";

export function playlistPageTrackId(url: string | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return;
  const spotify = parseSpotifyUrl(url);
  if (spotify?.type === "track") return `sp:${spotify.id}`;
  const page = new URL(url);
  if (page.hostname !== "www.youtube.com" || page.pathname !== "/watch") return;
  const videoId = parseYouTubeUrl(url);
  if (videoId) return `yt:${videoId}`;
}
