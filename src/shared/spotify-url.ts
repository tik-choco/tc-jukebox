export interface SpotifyUrl {
  type: "track" | "album" | "playlist";
  id: string;
}

export function parseSpotifyUrl(input: string): SpotifyUrl | undefined {
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "https:" || url.hostname !== "open.spotify.com" || url.username || url.password || url.port) return;
    const path = url.pathname.replace(/^\/intl-[a-z-]+\//i, "/");
    const match = /^\/(track|album|playlist)\/([A-Za-z0-9]{22})\/?$/.exec(path);
    if (!match) return;
    return { type: match[1] as SpotifyUrl["type"], id: match[2] };
  } catch {
    return undefined;
  }
}
