import { LocalizedError, localizedError, localizedMessage as t, type MessageKey } from "./localized-message";
import { diagnosticFetch } from "./diagnostic-fetch";
import { sanitizeArtwork, sanitizeTrack } from "../core/protocol";
import type { Track } from "../core/types";
import { parseSpotifyUrl } from "./spotify-url";
import type { SpotifyAuth } from "./storage";

const ACCOUNTS = "https://accounts.spotify.com";
const API = "https://api.spotify.com/v1";
const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;
export const SPOTIFY_TRIAL_ERROR = t("spotifyTheAppIsInSpotifyTrialModeAnd");
const safeLoginErrors = new Set([
  SPOTIFY_TRIAL_ERROR,
  t("spotifySaveYourSpotifyClientIDInSettings"),
  t("spotifyCouldNotRefreshSpotifyAuthorizationReconnectInSettings"),
  t("spotifySpotifyDidNotReturnTheInformationRequiredFor"),
  t("spotifyCouldNotConnectToSpotifyCheckYourClient"),
  t("spotifySpotifyConnectionCanceled"),
  t("spotifyCouldNotVerifyTheSpotifyAuthorizationResponse"),
  t("spotifySpotifyAccessWasNotAuthorized"),
  t("spotifySpotifySettingsChangedConnectAgain"),
]);

const SAFE_LOGIN_ERROR_CODES: ReadonlySet<MessageKey> = new Set([
  "spotifyTheAppIsInSpotifyTrialModeAnd",
  "spotifySaveYourSpotifyClientIDInSettings",
  "spotifyCouldNotRefreshSpotifyAuthorizationReconnectInSettings",
  "spotifySpotifyDidNotReturnTheInformationRequiredFor",
  "spotifyCouldNotConnectToSpotifyCheckYourClient",
  "spotifySpotifyConnectionCanceled",
  "spotifyCouldNotVerifyTheSpotifyAuthorizationResponse",
  "spotifySpotifyAccessWasNotAuthorized",
  "spotifySpotifySettingsChangedConnectAgain",
]);

export function spotifyLoginError(error: unknown): string {
  if (error instanceof SpotifyApiError) return error.message;
  if (error instanceof LocalizedError && SAFE_LOGIN_ERROR_CODES.has(error.code)) {
    return t(error.code, ...error.params);
  }
  if (error instanceof Error && safeLoginErrors.has(error.message)) return error.message;
  return t("spotifyCouldNotConnectToSpotifyTryAgainLater");
}

export function spotifyLoginLocalizedError(error: unknown): LocalizedError {
  if (error instanceof SpotifyApiError) return error;
  if (error instanceof LocalizedError && SAFE_LOGIN_ERROR_CODES.has(error.code)) return error;
  if (error instanceof Error) {
    for (const code of SAFE_LOGIN_ERROR_CODES) {
      if (error.message === t(code)) return localizedError(code);
    }
  }
  return localizedError("spotifyCouldNotConnectToSpotifyTryAgainLater");
}

function isUnregisteredError(message: string): boolean {
  return /user.{0,40}(?:not|may not be) (?:registered|allowlisted|authorized)|user.{0,40}not (?:on|in).{0,20}(?:allowlist|whitelist)|(?:development|trial) mode.{0,60}user/i.test(message);
}

async function errorMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  return text.slice(0, 4096);
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

async function tokenRequest(params: Record<string, string>, oldRefreshToken?: string): Promise<SpotifyAuth> {
  const response = await diagnosticFetch(`${ACCOUNTS}/api/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    if (isUnregisteredError(await errorMessage(response))) throw localizedError("spotifyTheAppIsInSpotifyTrialModeAnd");
    throw localizedError("spotifyCouldNotRefreshSpotifyAuthorizationReconnectInSettings");
  }
  const data = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  const refreshToken = data.refresh_token || oldRefreshToken;
  if (!data.access_token || !refreshToken || !data.expires_in || !Number.isFinite(data.expires_in)) {
    throw localizedError("spotifySpotifyDidNotReturnTheInformationRequiredFor");
  }
  return { clientId: params.client_id, accessToken: data.access_token, refreshToken, expiresAt: Date.now() + data.expires_in * 1000 };
}

export async function connectSpotify(clientId: string): Promise<SpotifyAuth> {
  if (!clientId.trim()) throw localizedError("spotifySaveYourSpotifyClientIDInSettings");
  const verifier = randomToken();
  const state = randomToken();
  const redirectUri = chrome.identity.getRedirectURL("spotify");
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "user-top-read",
    code_challenge_method: "S256",
    code_challenge: await pkceChallenge(verifier),
    state,
  });
  let result: string | undefined;
  try {
    result = await chrome.identity.launchWebAuthFlow({ url: `${ACCOUNTS}/authorize?${query}`, interactive: true });
  } catch (error) {
    if (error instanceof Error && isUnregisteredError(error.message)) throw localizedError("spotifyTheAppIsInSpotifyTrialModeAnd");
    throw localizedError("spotifyCouldNotConnectToSpotifyCheckYourClient");
  }
  if (!result) throw localizedError("spotifySpotifyConnectionCanceled");
  const redirect = new URL(result);
  const expected = new URL(redirectUri);
  if (redirect.origin !== expected.origin || redirect.pathname !== expected.pathname ||
      redirect.searchParams.get("state") !== state) {
    throw localizedError("spotifyCouldNotVerifyTheSpotifyAuthorizationResponse");
  }
  const code = redirect.searchParams.get("code");
  if (isUnregisteredError(`${redirect.searchParams.get("error") ?? ""} ${redirect.searchParams.get("error_description") ?? ""}`)) {
    throw localizedError("spotifyTheAppIsInSpotifyTrialModeAnd");
  }
  if (!code) throw localizedError("spotifySpotifyAccessWasNotAuthorized");
  const auth = await tokenRequest({
    client_id: clientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  try {
    const profile = await get<{ display_name?: string | null }>("/me", auth.accessToken);
    if (typeof profile.display_name === "string" && profile.display_name.trim()) auth.displayName = profile.display_name.trim().slice(0, 100);
  } catch (error) {
    if (error instanceof Error && error.message === SPOTIFY_TRIAL_ERROR) throw error;
    // Profile fields are optional with the existing user-top-read scope.
    if (error instanceof SpotifyApiError && error.status === 403) {
      await get("/me/top/tracks?limit=1", auth.accessToken);
    }
  }
  return auth;
}

export function refreshSpotify(clientId: string, refreshToken: string): Promise<SpotifyAuth> {
  return tokenRequest({
    client_id: clientId,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  }, refreshToken);
}

export class SpotifyApiError extends LocalizedError {
  constructor(readonly status: number) {
    super(
      status === 401 ? "spotifySpotifyAuthorizationExpiredReconnectInSettings"
        : status === 429 ? "spotifyTooManyRequestsToSpotifyTryAgainLater"
          : "spotifyCouldNotGetInformationFromSpotify1",
      status === 401 || status === 429 ? [] : [status],
    );
    this.name = "SpotifyApiError";
  }
}

async function get<T>(path: string, token: string): Promise<T> {
  const response = await diagnosticFetch(`${API}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    if (isUnregisteredError(await errorMessage(response))) throw localizedError("spotifyTheAppIsInSpotifyTrialModeAnd");
    throw new SpotifyApiError(response.status);
  }
  return await response.json() as T;
}

interface SpotifyTrack {
  id: string;
  name: string;
  artists: { name: string }[];
  album: { name?: string; images?: { url: string }[] };
  duration_ms: number;
}

function artwork(item: SpotifyTrack): string | undefined {
  return sanitizeArtwork(item.album.images?.[0]?.url);
}

function duration(item: SpotifyTrack): number | undefined {
  return item.duration_ms > 0 ? Math.round(item.duration_ms / 1000) : undefined;
}

export async function importTopTracks(token: string): Promise<Track[]> {
  const { items } = await get<{ items: SpotifyTrack[] }>("/me/top/tracks?limit=50", token);
  return items.filter((item) => SPOTIFY_ID.test(item.id) && item.name.trim()).map((item) => {
    const album = typeof item.album.name === "string" ? item.album.name.trim().slice(0, 200) : "";
    return {
      id: `sp:${item.id}`,
      spotifyId: item.id,
      title: item.name,
      artist: item.artists.map((artist) => artist.name).join(", "),
      ...(album ? { album } : {}),
      artwork: artwork(item),
      durationSec: duration(item),
      tags: [],
    };
  });
}

type SpotifyTrackPage<T> = { items: T[]; next?: string | null };

export async function importSpotifyUrl(input: string, token: string): Promise<Track[]> {
  const url = parseSpotifyUrl(input);
  if (!url) throw localizedError("spotifyEmbedEnterASpotifyTrackAlbumOrPlaylistURL");
  type Item = Partial<SpotifyTrack>;
  let items: (Item | null)[];
  let albumArtwork: string | undefined;
  if (url.type === "track") {
    items = [await get<Item>(`/tracks/${url.id}`, token)];
  } else {
    const path = url.type === "album" ? `/albums/${url.id}/tracks` : `/playlists/${url.id}/tracks`;
    items = [];
    if (url.type === "album") {
      const album = await get<{ images?: { url: string }[]; tracks: SpotifyTrackPage<Item> }>(`/albums/${url.id}`, token);
      albumArtwork = album.images?.[0]?.url;
      items.push(...album.tracks.items);
      if (!album.tracks.next || !items.length) return spotifyUrlTracks(items, albumArtwork);
    }
    for (let offset = items.length; offset < 100;) {
      const page = await get<SpotifyTrackPage<Item | { track: Item | null }>>(
        `${path}?limit=${Math.min(50, 100 - offset)}&offset=${offset}`, token,
      );
      items.push(...page.items.map(item => item && "track" in item ? item.track : item));
      if (!page.next || !page.items.length) break;
      offset += page.items.length;
    }
  }
  return spotifyUrlTracks(items, albumArtwork);
}

function spotifyUrlTracks(items: (Partial<SpotifyTrack> | null)[], albumArtwork?: string): Track[] {
  const tracks = new Map<string, Track>();
  for (const item of items.slice(0, 100)) {
    if (!item) continue;
    const track = sanitizeTrack({
      spotifyId: item.id, title: item.name, artist: item.artists?.map(artist => artist.name).join(", "),
      durationSec: typeof item.duration_ms === "number" ? item.duration_ms / 1000 : undefined,
      artwork: item.album?.images?.[0]?.url ?? albumArtwork,
    });
    if (track?.artist && !tracks.has(track.id)) tracks.set(track.id, track);
  }
  if (!tracks.size) throw localizedError("spotifyCouldNotGetInformationFromSpotify1", 404);
  return [...tracks.values()];
}
