declare const __SPOTIFY_CLIENT_ID__: string;
declare const __SPOTIFY_ENABLED__: boolean;

/**
 * Whether this build ships Spotify integration. Builds define it from TCJB_SPOTIFY (default off).
 * When the define is absent (unit tests, tooling) Spotify is treated as enabled so the full code path stays covered.
 */
export function isSpotifyEnabled(): boolean {
  return typeof __SPOTIFY_ENABLED__ === "undefined" ? true : __SPOTIFY_ENABLED__ === true;
}

export function getBuiltInSpotifyClientId(): string {
  if (!isSpotifyEnabled()) return "";
  return typeof __SPOTIFY_CLIENT_ID__ === "undefined" ? "" : __SPOTIFY_CLIENT_ID__;
}

export function resolveSpotifyClientId(customId: string): string {
  if (!isSpotifyEnabled()) return "";
  return customId.trim() || getBuiltInSpotifyClientId();
}
