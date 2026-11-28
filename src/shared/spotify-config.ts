declare const __SPOTIFY_CLIENT_ID__: string;

export function getBuiltInSpotifyClientId(): string {
  return typeof __SPOTIFY_CLIENT_ID__ === "undefined" ? "" : __SPOTIFY_CLIENT_ID__;
}

export function resolveSpotifyClientId(customId: string): string {
  return customId.trim() || getBuiltInSpotifyClientId();
}
