import { normalizeTag, normalizeTags } from "../core/features";
import { sanitizeArtwork } from "../core/protocol";
import type { Track } from "../core/types";
import type { SpotifyAuth } from "./storage";

const ACCOUNTS = "https://accounts.spotify.com";
const API = "https://api.spotify.com/v1";
const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;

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
  const response = await fetch(`${ACCOUNTS}/api/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("Spotify の認証を更新できませんでした。設定から再接続してください。");
  const data = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  const refreshToken = data.refresh_token || oldRefreshToken;
  if (!data.access_token || !refreshToken || !data.expires_in || !Number.isFinite(data.expires_in)) {
    throw new Error("Spotify から認証に必要な情報を受け取れませんでした。");
  }
  return { accessToken: data.access_token, refreshToken, expiresAt: Date.now() + data.expires_in * 1000 };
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
  } catch {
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
  if (!code) throw new Error("Spotify への接続が承認されませんでした。");
  return tokenRequest({
    client_id: clientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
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
  const response = await fetch(`${API}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new SpotifyApiError(response.status);
  return await response.json() as T;
}

interface SpotifyArtist {
  id: string;
  name: string;
  genres?: string[];
}

interface SpotifyTrack {
  id: string;
  name: string;
  artists: SpotifyArtist[];
  album: { images?: { url: string }[] };
  duration_ms: number;
}

function artwork(item: SpotifyTrack): string | undefined {
  return sanitizeArtwork(item.album.images?.[0]?.url);
}

function duration(item: SpotifyTrack): number | undefined {
  return item.duration_ms > 0 ? Math.round(item.duration_ms / 1000) : undefined;
}

async function artistGenres(artists: SpotifyArtist[], token: string): Promise<string[]> {
  const ids = [...new Set(artists.map((artist) => artist.id).filter((id) => SPOTIFY_ID.test(id)))];
  if (!ids.length) return [];
  let details: (SpotifyArtist | null)[];
  try {
    const query = new URLSearchParams({ ids: ids.join(",") });
    details = (await get<{ artists: (SpotifyArtist | null)[] }>(`/artists?${query}`, token)).artists;
  } catch (error) {
    // Development Mode supports individual artist lookups.
    if (!(error instanceof SpotifyApiError) || ![403, 404].includes(error.status)) throw error;
    details = await Promise.all(ids.map((id) => get<SpotifyArtist>(`/artists/${id}`, token)));
  }
  return details.flatMap((artist) => artist?.genres ?? []);
}

export async function enrichTrack(track: Track, token: string): Promise<Track> {
  const q = [track.title, track.artist].filter(Boolean).join(" ");
  const query = new URLSearchParams({ q, type: "track", limit: "5" });
  const { tracks } = await get<{ tracks: { items: SpotifyTrack[] } }>(`/search?${query}`, token);
  const item = tracks.items.find((candidate) => candidate.id === track.spotifyId)
    ?? tracks.items.find((candidate) =>
      normalizeTag(candidate.name) === normalizeTag(track.title) &&
      (!track.artist || candidate.artists.some((artist) => normalizeTag(track.artist).includes(normalizeTag(artist.name)))))
    ?? tracks.items[0];
  if (!item || !SPOTIFY_ID.test(item.id)) throw new Error("Spotify に該当する曲が見つかりませんでした。");
  const genres = await artistGenres(item.artists, token);
  return {
    ...track,
    spotifyId: item.id,
    artwork: artwork(item) ?? track.artwork,
    durationSec: duration(item) ?? track.durationSec,
    tags: normalizeTags([...track.tags, ...genres]),
  };
}

export async function importTopTracks(token: string): Promise<Track[]> {
  const { items } = await get<{ items: SpotifyTrack[] }>("/me/top/tracks?limit=50", token);
  return items.filter((item) => SPOTIFY_ID.test(item.id) && item.name.trim()).map((item) => ({
    id: `sp:${item.id}`,
    spotifyId: item.id,
    title: item.name,
    artist: item.artists.map((artist) => artist.name).join(", "),
    artwork: artwork(item),
    durationSec: duration(item),
    tags: [],
  }));
}
