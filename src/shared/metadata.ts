import { diagnosticFetch } from "./diagnostic-fetch";
import { normalizeTag, normalizeTags } from "../core/features";
import { sanitizeArtwork } from "../core/protocol";
import type { Track } from "../core/types";

type FetchImpl = typeof fetch;
type Sleep = (milliseconds: number) => Promise<void>;

export class MetadataError extends Error {
  constructor(public readonly provider: string, public readonly status?: number, public partial?: Track) {
    super(`${provider} から曲情報を取得できませんでした。時間をおいて再試行してください。`);
    this.name = "MetadataError";
  }
}

function cleanChannel(channel: string): string {
  return channel.replace(/\s*-\s*Topic\s*$/i, "").replace(/VEVO\s*$/i, "")
    .replace(/(?:\s*[-–—|]?\s*)(?:Official(?:\s+(?:YouTube\s+)?Channel)?|公式(?:チャンネル)?)\s*$/i, "").trim();
}

function cleanTitle(title: string): string {
  const decoration = /^(?:official(?:\s+(?:(?:music\s*)?video|audio|mv))?|music\s*video|lyric(?:s)?\s*video|mv|pv|hd|4k|歌詞付き|日本語字幕)(?:\s*[|/,-]?\s*(?:hd|4k))*$/i;
  return title.replace(/[([【]([^\])】]*)[\])】]/g, (whole, inner: string) => decoration.test(inner.trim()) ? "" : whole)
    .replace(/\s*(?:[-–—|/]\s*)?(?:official\s+(?:music\s+video|video|audio)|lyric(?:s)?\s+video)\s*$/i, "")
    .replace(/\s+/g, " ").trim();
}

/** 動画の飾りとチャンネル表記を取り除く。カバーなど曲の意味を変える語は残す。 */
export function parseVideoTitle(title: string, channel: string): { artist: string; title: string } {
  const { artist, title: parsedTitle } = parseVideoTitleDetails(title, channel);
  return { artist, title: parsedTitle };
}

export function parseVideoTitleDetails(title: string, channel: string): {
  artist: string; title: string; aiTitleFallback?: true; aiVideoSource?: { title: string; channel: string };
} {
  const cleaned = cleanTitle(title);
  const quoted = cleaned.match(/^(.+?)\s*[『「](.+?)[』」](.*)$/);
  if (quoted) return { artist: cleanChannel(quoted[1]), title: `${quoted[2]}${quoted[3]}`.trim() };
  const split = cleaned.match(/^(.+?)\s+[-–—－|／/]\s+(.+)$/);
  if (split) return { artist: cleanChannel(split[1]), title: split[2].trim() };
  const bareQuoted = cleaned.match(/^[『「](.+)[』」]$/);
  return {
    artist: cleanChannel(channel), title: bareQuoted?.[1].trim() ?? cleaned, aiTitleFallback: true,
    aiVideoSource: { title: title.trim().slice(0, 200), channel: channel.trim().slice(0, 120) },
  };
}

export interface ItunesMatch {
  title: string;
  artist: string;
  album?: string;
  artwork?: string;
  durationSec?: number;
  genre?: string;
  trusted: boolean;
}

async function requestJson(provider: string, url: string, fetchImpl: FetchImpl): Promise<unknown> {
  try {
    const response = await diagnosticFetch(url, { signal: AbortSignal.timeout(10000) }, fetchImpl);
    if (!response.ok) throw new MetadataError(provider, response.status);
    return await response.json();
  } catch (error) {
    if (error instanceof MetadataError) throw error;
    throw new MetadataError(provider);
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export async function lookupItunes(artist: string, title: string, fetchImpl: FetchImpl = fetch): Promise<ItunesMatch | undefined> {
  const query = new URLSearchParams({ term: `${artist} ${title}`, entity: "song", limit: "5", country: "JP" });
  const data = record(await requestJson("iTunes", `https://itunes.apple.com/search?${query}`, fetchImpl));
  if (!Array.isArray(data.results)) throw new MetadataError("iTunes");
  const normalizedTitle = normalizeTag(title);
  const normalizedArtist = normalizeTag(artist);
  const candidates = data.results.map(record).filter((item) => typeof item.trackName === "string" && typeof item.artistName === "string");
  const artistMatches = (item: Record<string, unknown>) => {
    const candidate = normalizeTag(item.artistName as string);
    return !!normalizedArtist && !!candidate && (candidate.includes(normalizedArtist) || normalizedArtist.includes(candidate));
  };
  const exact = candidates.find((item) => normalizeTag(item.trackName as string) === normalizedTitle && artistMatches(item));
  const candidate = exact ?? candidates[0];
  if (!candidate || !normalizedTitle) return;
  const candidateTitle = normalizeTag(candidate.trackName as string);
  // A suffix such as a release/version annotation is acceptable as a fallback.
  const related = candidateTitle === normalizedTitle || (Math.min(candidateTitle.length, normalizedTitle.length) >= 4
    && (candidateTitle.includes(normalizedTitle) || normalizedTitle.includes(candidateTitle)));
  if (!related) return;
  const duration = candidate.trackTimeMillis;
  const album = typeof candidate.collectionName === "string" ? candidate.collectionName.trim().slice(0, 200) : "";
  return {
    title: (candidate.trackName as string).trim().slice(0, 200),
    artist: (candidate.artistName as string).trim().slice(0, 120),
    ...(album ? { album } : {}),
    artwork: typeof candidate.artworkUrl100 === "string" ? sanitizeArtwork(candidate.artworkUrl100.replace("100x100bb", "600x600bb")) : undefined,
    durationSec: typeof duration === "number" && duration > 0 && duration < 36000000 ? Math.round(duration / 1000) : undefined,
    genre: typeof candidate.primaryGenreName === "string" ? candidate.primaryGenreName : undefined,
    trusted: !!exact,
  };
}

export async function lookupArtistTags(artist: string, fetchImpl: FetchImpl = fetch): Promise<string[]> {
  if (!artist.trim()) return [];
  const escaped = artist.replace(/[\\"]/g, "\\$&");
  const query = new URLSearchParams({ query: `artist:"${escaped}"`, limit: "1", fmt: "json" });
  const data = record(await requestJson("MusicBrainz", `https://musicbrainz.org/ws/2/artist?${query}`, fetchImpl));
  if (!Array.isArray(data.artists)) throw new MetadataError("MusicBrainz");
  const tags = record(data.artists[0]).tags;
  if (!Array.isArray(tags)) return [];
  return normalizeTags(tags.map(record).filter((tag) => typeof tag.name === "string")
    .sort((a, b) => (typeof b.count === "number" ? b.count : 0) - (typeof a.count === "number" ? a.count : 0))
    .slice(0, 6).map((tag) => tag.name as string), 6);
}

/** Calls are serialized, including failures, and spaced by their start time. */
export function createRateQueue(interval: number, now: () => number = Date.now, sleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  let tail: Promise<unknown> = Promise.resolve();
  let nextAt = 0;
  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(async () => {
      const wait = nextAt - now();
      if (wait > 0) await sleep(wait);
      nextAt = now() + interval;
      return task();
    });
    tail = result.catch(() => undefined);
    return result;
  };
}

export const META_CACHE_TTL = 30 * 24 * 60 * 60 * 1000;
export interface MetaCacheEntry {
  checkedAt: number;
  accessedAt: number;
  match?: ItunesMatch;
  tags: string[];
  itunesComplete?: boolean;
  musicBrainzComplete?: boolean;
}
export type MetaCache = Record<string, MetaCacheEntry>;
interface CacheStorage {
  get(keys: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export function metadataCacheKey(artist: string, title: string): string {
  return `ta:${normalizeTag(artist)}|${normalizeTag(title)}`;
}

export function pruneMetaCache(cache: MetaCache, now: number): MetaCache {
  return Object.fromEntries(Object.entries(cache)
    .filter(([, entry]) => entry && Number.isFinite(entry.checkedAt) && now - entry.checkedAt < META_CACHE_TTL && entry.checkedAt <= now && Array.isArray(entry.tags))
    .sort(([, a], [, b]) => b.accessedAt - a.accessedAt).slice(0, 500));
}

export function createMetadataDeps(options: { fetchImpl?: FetchImpl; storage?: CacheStorage; now?: () => number; sleep?: Sleep } = {}) {
  const now = options.now ?? Date.now;
  return {
    fetchImpl: options.fetchImpl ?? fetch,
    storage: options.storage,
    now,
    itunesQueue: createRateQueue(3500, now, options.sleep),
    musicBrainzQueue: createRateQueue(1200, now, options.sleep),
    // Cache read/modify/write is serialized even if callers enrich concurrently.
    cacheQueue: createRateQueue(0, now, options.sleep),
  };
}
export type MetadataDeps = ReturnType<typeof createMetadataDeps>;
const defaultDeps = createMetadataDeps();

export function metadataRetry(previousFailures: number, now = Date.now()): { failures: number; retryAt: number } {
  const failures = Math.min(previousFailures + 1, 6);
  const delay = Math.min(30_000 * 2 ** (failures - 1), 15 * 60_000);
  return { failures, retryAt: now + delay };
}

export async function enrichKeyless(track: Track, deps: MetadataDeps = defaultDeps): Promise<Track> {
  // Track fields already contain song metadata. Raw video titles are parsed at import.
  const key = metadataCacheKey(track.artist, track.title);
  let cacheKey = key;
  const cached = await deps.cacheQueue(async () => {
    if (!deps.storage) return;
    const stored = await deps.storage.get("metaCache");
    const cache = pruneMetaCache((stored.metaCache ?? {}) as MetaCache, deps.now());
    const selected = cache[key] ? [key, cache[key]] as const
      : Object.entries(cache).find(([, item]) => item.match?.trusted && metadataCacheKey(item.match.artist, item.match.title) === key);
    const entry = selected?.[1];
    if (selected) cacheKey = selected[0];
    if (entry) entry.accessedAt = deps.now();
    await deps.storage.set({ metaCache: cache });
    return entry;
  });
  const legacyComplete = !!cached && cached.itunesComplete === undefined && cached.musicBrainzComplete === undefined;
  const metadata: MetaCacheEntry = {
    checkedAt: deps.now(), accessedAt: deps.now(), tags: [], ...cached,
    itunesComplete: cached?.itunesComplete ?? legacyComplete,
    musicBrainzComplete: cached?.musicBrainzComplete ?? legacyComplete,
  };
  let failure: MetadataError | undefined;
  let updated = false;
  if (!metadata.itunesComplete) {
    try {
      metadata.match = await deps.itunesQueue(() => lookupItunes(track.artist, track.title, deps.fetchImpl));
      metadata.itunesComplete = true;
      updated = true;
    } catch (error) {
      failure = error instanceof MetadataError ? error : new MetadataError("iTunes");
    }
  }
  if (!metadata.musicBrainzComplete) {
    try {
      const artist = metadata.match?.trusted ? metadata.match.artist : track.artist;
      metadata.tags = await deps.musicBrainzQueue(() => lookupArtistTags(artist, deps.fetchImpl));
      metadata.musicBrainzComplete = true;
      updated = true;
    } catch (error) {
      failure ??= error instanceof MetadataError ? error : new MetadataError("MusicBrainz");
    }
  }
  if (updated) {
    metadata.checkedAt = deps.now();
    metadata.accessedAt = deps.now();
    await deps.cacheQueue(async () => {
      if (!deps.storage) return;
      const stored = await deps.storage.get("metaCache");
      await deps.storage.set({ metaCache: pruneMetaCache({ ...(stored.metaCache as MetaCache ?? {}), [cacheKey]: metadata }, deps.now()) });
    });
  }
  const match = metadata.match?.trusted ? metadata.match : undefined;
  const result = {
    ...track,
    ...(match ? { title: match.title, artist: match.artist, artwork: match.artwork ?? track.artwork, durationSec: match.durationSec ?? track.durationSec } : {}),
    ...(match?.album && !track.album ? { album: match.album } : {}),
    tags: normalizeTags([...track.tags, ...(match?.genre ? [match.genre] : []), ...metadata.tags]),
  };
  if (failure) {
    if (metadata.itunesComplete || metadata.musicBrainzComplete) failure.partial = result;
    throw failure;
  }
  return result;
}
