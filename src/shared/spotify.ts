import { diagnosticFetch } from "./diagnostic-fetch";
import { sanitizeArtwork } from "../core/protocol";
import type { Track } from "../core/types";
import type { SpotifyAuth } from "./storage";

const ACCOUNTS = "https://accounts.spotify.com";
const API = "https://api.spotify.com/v1";
const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;
export const SPOTIFY_TRIAL_ERROR = "このアプリは現在 Spotify の試験モードのため、登録された利用者だけが使えます。";
const safeLoginErrors = new Set([
  SPOTIFY_TRIAL_ERROR,
  "設定で Spotify Client ID を保存してください。",
  "Spotify の認証を更新できませんでした。設定から再接続してください。",
  "Spotify から認証に必要な情報を受け取れませんでした。",
  "Spotify の接続を完了できませんでした。Client ID とリダイレクト URI を確認してください。",
  "Spotify の接続がキャンセルされました。",
  "Spotify の認証応答を確認できませんでした。",
  "Spotify への接続が承認されませんでした。",
  "Spotify の設定が変更されました。再度接続してください。",
]);

export function spotifyLoginError(error: unknown): string {
  if (error instanceof SpotifyApiError || (error instanceof Error && safeLoginErrors.has(error.message))) return error.message;
  return "Spotify の接続を完了できませんでした。時間をおいて再度お試しください。";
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
    if (isUnregisteredError(await errorMessage(response))) throw new Error(SPOTIFY_TRIAL_ERROR);
    throw new Error("Spotify の認証を更新できませんでした。設定から再接続してください。");
  }
  const data = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  const refreshToken = data.refresh_token || oldRefreshToken;
  if (!data.access_token || !refreshToken || !data.expires_in || !Number.isFinite(data.expires_in)) {
    throw new Error("Spotify から認証に必要な情報を受け取れませんでした。");
  }
  return { clientId: params.client_id, accessToken: data.access_token, refreshToken, expiresAt: Date.now() + data.expires_in * 1000 };
}

export async function connectSpotify(clientId: string): Promise<SpotifyAuth> {
  if (!clientId.trim()) throw new Error("設定で Spotify Client ID を保存してください。");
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
    if (error instanceof Error && isUnregisteredError(error.message)) throw new Error(SPOTIFY_TRIAL_ERROR);
    throw new Error("Spotify の接続を完了できませんでした。Client ID とリダイレクト URI を確認してください。");
  }
  if (!result) throw new Error("Spotify の接続がキャンセルされました。");
  const redirect = new URL(result);
  const expected = new URL(redirectUri);
  if (redirect.origin !== expected.origin || redirect.pathname !== expected.pathname ||
      redirect.searchParams.get("state") !== state) {
    throw new Error("Spotify の認証応答を確認できませんでした。");
  }
  const code = redirect.searchParams.get("code");
  if (isUnregisteredError(`${redirect.searchParams.get("error") ?? ""} ${redirect.searchParams.get("error_description") ?? ""}`)) {
    throw new Error(SPOTIFY_TRIAL_ERROR);
  }
  if (!code) throw new Error("Spotify への接続が承認されませんでした。");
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

export class SpotifyApiError extends Error {
  constructor(readonly status: number) {
    super(status === 401 ? "Spotify の認証が期限切れです。設定から再接続してください。"
      : status === 429 ? "Spotify へのリクエストが集中しています。時間をおいてお試しください。"
      : `Spotify から情報を取得できませんでした（${status}）。`);
  }
}

async function get<T>(path: string, token: string): Promise<T> {
  const response = await diagnosticFetch(`${API}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    if (isUnregisteredError(await errorMessage(response))) throw new Error(SPOTIFY_TRIAL_ERROR);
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
