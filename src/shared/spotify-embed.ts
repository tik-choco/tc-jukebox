import { localizedMessage as t } from "./localized-message";
import { diagnosticFetch } from "./diagnostic-fetch";
import { sanitizeTrack } from "../core/protocol";
import type { Track } from "../core/types";

export interface SpotifyUrl {
  type: "track" | "album" | "playlist";
  id: string;
}

const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;
const STRUCTURE_ERROR = t("spotifyEmbedCouldNotReadTrackDetailsFromThePublic");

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

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function artistName(value: unknown): string | undefined {
  if (!Array.isArray(value)) return;
  const names = value.map((artist) => record(artist).name)
    .filter((name): name is string => typeof name === "string" && Boolean(name.trim()));
  return names.length ? names.join(", ") : undefined;
}

function imageUrl(entity: Record<string, unknown>): unknown {
  const visual = record(entity.visualIdentity);
  const cover = record(entity.coverArt);
  const images = Array.isArray(visual.image) ? visual.image : Array.isArray(cover.sources) ? cover.sources : [];
  return record(images[0]).url;
}

/** Read only embedded JSON. Page markup is never inserted into the document. */
export function parseSpotifyEmbed(html: string): Track[] {
  const scripts = html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi);
  const script = [...scripts].find((match) => /\bid\s*=\s*(["'])__NEXT_DATA__\1/i.test(match[1]));
  if (!script) throw new Error(STRUCTURE_ERROR);
  let data: unknown;
  try {
    data = JSON.parse(script[2]);
  } catch {
    throw new Error(STRUCTURE_ERROR);
  }
  const entity = record(record(record(record(record(data).props).pageProps).state).data).entity;
  const item = record(entity);
  const candidates = item.type === "track" ? [item] : item.trackList;
  if (!Array.isArray(candidates)) throw new Error(STRUCTURE_ERROR);
  const tracks: Track[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const candidate = record(raw);
    const id = typeof candidate.uri === "string" ? /^spotify:track:([A-Za-z0-9]{22})$/.exec(candidate.uri)?.[1] : undefined;
    if (!id || !SPOTIFY_ID.test(id) || seen.has(id)) continue;
    const artist = artistName(candidate.artists) ?? candidate.subtitle;
    if (typeof artist !== "string" || !artist.trim()) continue;
    const durationMs = candidate.duration ?? candidate.duration_ms;
    const track = sanitizeTrack({
      spotifyId: id,
      title: candidate.title ?? candidate.name,
      artist,
      durationSec: typeof durationMs === "number" && Number.isFinite(durationMs) ? durationMs / 1000 : undefined,
      artwork: imageUrl(candidate) ?? imageUrl(item),
      tags: [],
    });
    if (track) {
      seen.add(id);
      tracks.push(track);
      if (tracks.length === 100) break;
    }
  }
  if (!tracks.length) throw new Error(STRUCTURE_ERROR);
  return tracks;
}

export async function importSpotifyUrl(input: string, fetchImpl: typeof fetch = fetch): Promise<Track[]> {
  const url = parseSpotifyUrl(input);
  if (!url) throw new Error(t("spotifyEmbedEnterASpotifyTrackAlbumOrPlaylistURL"));
  let response: Response;
  try {
    response = await diagnosticFetch(`https://open.spotify.com/embed/${url.type}/${url.id}`, { signal: AbortSignal.timeout(10000) }, fetchImpl);
  } catch {
    throw new Error(t("spotifyEmbedCouldNotConnectToThePublicSpotifyPage"));
  }
  if (!response.ok) throw new Error(t("spotifyEmbedCouldNotLoadThePublicSpotifyPage1", response.status));
  return parseSpotifyEmbed(await response.text());
}
