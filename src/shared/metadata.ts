import { AppError } from "./app-error";
import { diagnosticFetch } from "./diagnostic-fetch";
import { normalizeTag, normalizeTags } from "../core/features";
import type { Track } from "../core/types";

type FetchImpl = typeof fetch;
type Sleep = (milliseconds: number) => Promise<void>;

export class MetadataError extends AppError {
  constructor(public readonly provider: string, public readonly status?: number, public partial?: Track) {
    super("errMetadataFetchFailed", provider);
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
  /** Credits are fetched on demand and never count toward the legacy completion guess. */
  credits?: TrackCredits;
  creditsComplete?: boolean;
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

/** Identifies the trusted match values that the credit search uses. */
function creditsQueryKey(match: ItunesMatch | undefined): string {
  return match?.trusted ? JSON.stringify([match.title, match.artist, match.durationSec ?? null]) : "";
}

/** Finds an entry by its own key, or by a trusted canonical match that normalizes to the key. */
function selectCacheEntry(cache: MetaCache, key: string): readonly [string, MetaCacheEntry] | undefined {
  return cache[key] ? [key, cache[key]] as const
    : Object.entries(cache).find(([, item]) => item.match?.trusted && metadataCacheKey(item.match.artist, item.match.title) === key);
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
    const selected = selectCacheEntry(cache, key);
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
  const previousCreditsQuery = creditsQueryKey(metadata.match);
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
      const cache = { ...(stored.metaCache as MetaCache ?? {}) };
      // Credits may have been saved while this lookup ran. They are kept unless the canonical match changed.
      const current = cache[cacheKey];
      const { credits: _credits, creditsComplete: _creditsComplete, ...entry } = metadata;
      cache[cacheKey] = current?.creditsComplete === true && creditsQueryKey(metadata.match) === previousCreditsQuery
        ? { ...entry, credits: current.credits, creditsComplete: true } : entry;
      await deps.storage.set({ metaCache: pruneMetaCache(cache, deps.now()) });
    });
  }
  const match = metadata.match?.trusted ? metadata.match : undefined;
  const result = {
    ...track,
    ...(match ? { title: match.title, artist: match.artist, durationSec: match.durationSec ?? track.durationSec } : {}),
    ...(match?.album && !track.album ? { album: match.album } : {}),
    tags: normalizeTags([...track.tags, ...(match?.genre ? [match.genre] : []), ...metadata.tags]),
  };
  if (failure) {
    if (metadata.itunesComplete || metadata.musicBrainzComplete) failure.partial = result;
    throw failure;
  }
  return result;
}

export const CREDIT_ROLES = ["lyricist", "composer", "writer", "arranger", "producer"] as const;
export type CreditRole = typeof CREDIT_ROLES[number];
export type TrackCredits = { role: CreditRole; names: string[] }[];
export const MAX_CREDIT_NAMES_PER_ROLE = 8;
export const MAX_CREDITS_TOTAL = 24;
const MAX_CREDIT_NAME_LENGTH = 80;
const CREDIT_DURATION_TOLERANCE_SEC = 7;
const CREDIT_MIN_SCORE = 90;
const MBID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECORDING_ROLES: Record<string, CreditRole> = { arranger: "arranger", producer: "producer" };
const WORK_ROLES: Record<string, CreditRole> = { lyricist: "lyricist", composer: "composer", writer: "writer", arranger: "arranger" };

function normalizeCreditMatch(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function escapeLucene(value: string): string {
  return value.replace(/[\\"]/g, "\\$&");
}

/** Removes control characters, collapses spaces and keeps at most 80 code points. */
export function cleanCreditName(value: unknown): string {
  if (typeof value !== "string") return "";
  const collapsed = value.replace(/[\x09-\x0D\x85\p{Zl}\p{Zp}]+/gu, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim();
  return Array.from(collapsed).slice(0, MAX_CREDIT_NAME_LENGTH).join("").trim();
}

/** Groups names by role in the fixed role order, deduplicates and applies the per-role and total limits. */
export function buildTrackCredits(pairs: Iterable<readonly [CreditRole, unknown]>): TrackCredits {
  const grouped = new Map<CreditRole, string[]>();
  const seen = new Map<CreditRole, Set<string>>();
  for (const [role, raw] of pairs) {
    const name = cleanCreditName(raw);
    if (!name) continue;
    const keys = seen.get(role) ?? new Set<string>();
    const key = normalizeCreditMatch(name);
    if (keys.has(key)) continue;
    keys.add(key);
    seen.set(role, keys);
    grouped.set(role, [...grouped.get(role) ?? [], name]);
  }
  const credits: TrackCredits = [];
  let total = 0;
  for (const role of CREDIT_ROLES) {
    const names = (grouped.get(role) ?? []).slice(0, Math.min(MAX_CREDIT_NAMES_PER_ROLE, MAX_CREDITS_TOTAL - total));
    if (!names.length) continue;
    credits.push({ role, names });
    total += names.length;
  }
  return credits;
}

/** Returns sanitized credits from storage, or undefined when the stored value is malformed. */
export function readStoredCredits(value: unknown): TrackCredits | undefined {
  if (!Array.isArray(value)) return;
  const pairs: [CreditRole, unknown][] = [];
  for (const item of value) {
    const entry = record(item);
    if (!CREDIT_ROLES.includes(entry.role as CreditRole) || !Array.isArray(entry.names)) return;
    if (!entry.names.every((name) => typeof name === "string")) return;
    for (const name of entry.names) pairs.push([entry.role as CreditRole, name]);
  }
  return buildTrackCredits(pairs);
}

function creditArtistNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  let joined = "";
  for (const item of value.map(record)) {
    const name = typeof item.name === "string" ? item.name : "";
    const artistName = record(item.artist).name;
    if (name) names.push(name);
    if (typeof artistName === "string") names.push(artistName);
    joined += `${name || (typeof artistName === "string" ? artistName : "")}${typeof item.joinphrase === "string" ? item.joinphrase : ""}`;
  }
  if (joined) names.push(joined);
  return names;
}

/**
 * Searches one MusicBrainz recording for credit lookup. The duration is never sent and only selects
 * among candidates. Returns undefined when no candidate is reliable enough.
 */
export async function searchRecordingForCredits(title: string, artist: string, durationSec: number | undefined, fetchImpl: FetchImpl = fetch): Promise<string | undefined> {
  const normalizedTitle = normalizeCreditMatch(title);
  const normalizedArtist = normalizeCreditMatch(artist);
  if (!normalizedTitle || !normalizedArtist) return;
  const query = new URLSearchParams({
    query: `recording:"${escapeLucene(title.trim())}" AND artist:"${escapeLucene(artist.trim())}"`, limit: "5", fmt: "json",
  });
  const data = record(await requestJson("MusicBrainz", `https://musicbrainz.org/ws/2/recording?${query}`, fetchImpl));
  if (!Array.isArray(data.recordings)) throw new MetadataError("MusicBrainz");
  const knownDuration = typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0 ? durationSec : undefined;
  const candidates = data.recordings.map(record).flatMap((item) => {
    const id = item.id;
    const score = typeof item.score === "number" ? item.score : Number(item.score);
    if (typeof id !== "string" || !MBID_PATTERN.test(id) || !Number.isFinite(score) || score < CREDIT_MIN_SCORE) return [];
    if (typeof item.title !== "string" || normalizeCreditMatch(item.title) !== normalizedTitle) return [];
    if (!creditArtistNames(item["artist-credit"]).some((name) => normalizeCreditMatch(name) === normalizedArtist)) return [];
    const length = typeof item.length === "number" && Number.isFinite(item.length) && item.length > 0 ? item.length / 1000 : undefined;
    const difference = knownDuration !== undefined && length !== undefined ? Math.abs(length - knownDuration) : Infinity;
    if (difference !== Infinity && difference > CREDIT_DURATION_TOLERANCE_SEC) return [];
    return [{ id: id.toLowerCase(), score, difference }];
  });
  candidates.sort((a, b) => a.difference === b.difference ? b.score - a.score : a.difference - b.difference);
  return candidates[0]?.id;
}

function relationName(relation: Record<string, unknown>): unknown {
  const credited = relation["target-credit"];
  if (typeof credited === "string" && credited.trim()) return credited;
  return record(relation.artist).name;
}

function artistRelations(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.map(record).filter((relation) => relation["target-type"] === "artist" || (relation.artist && typeof relation.artist === "object"));
}

/** Fetches writer, arranger and producer credits of one recording. Performers and engineers are ignored. */
export async function lookupRecordingCredits(mbid: string, fetchImpl: FetchImpl = fetch): Promise<TrackCredits> {
  if (!MBID_PATTERN.test(mbid)) throw new MetadataError("MusicBrainz");
  const query = new URLSearchParams({ inc: "artist-rels work-rels work-level-rels", fmt: "json" });
  const data = record(await requestJson("MusicBrainz", `https://musicbrainz.org/ws/2/recording/${mbid.toLowerCase()}?${query}`, fetchImpl));
  if (!Array.isArray(data.relations)) throw new MetadataError("MusicBrainz");
  const pairs: [CreditRole, unknown][] = [];
  for (const relation of artistRelations(data.relations)) {
    const role = typeof relation.type === "string" ? RECORDING_ROLES[relation.type] : undefined;
    if (role) pairs.push([role, relationName(relation)]);
  }
  for (const relation of data.relations.map(record)) {
    const work = record(relation.work);
    for (const workRelation of artistRelations(work.relations)) {
      const role = typeof workRelation.type === "string" ? WORK_ROLES[workRelation.type] : undefined;
      if (role) pairs.push([role, relationName(workRelation)]);
    }
  }
  return buildTrackCredits(pairs);
}

/** Returns credits already saved in the cache without any network request, or undefined when none are saved. */
export async function readCachedCredits(track: Track, deps: MetadataDeps = defaultDeps): Promise<TrackCredits | undefined> {
  if (track.localAudioId) return [];
  const key = metadataCacheKey(track.artist, track.title);
  const entry = await deps.cacheQueue(async () => {
    if (!deps.storage) return;
    const stored = await deps.storage.get("metaCache");
    return selectCacheEntry(pruneMetaCache((stored.metaCache ?? {}) as MetaCache, deps.now()), key)?.[1];
  });
  return entry?.creditsComplete === true ? readStoredCredits(entry.credits) : undefined;
}

/**
 * Returns cached credits, or searches and fetches them once and caches the result, including an empty one.
 * Failures are not cached and are not retried here.
 */
export async function fetchTrackCredits(track: Track, deps: MetadataDeps = defaultDeps): Promise<TrackCredits> {
  if (track.localAudioId) return [];
  const key = metadataCacheKey(track.artist, track.title);
  const cached = await deps.cacheQueue(async () => {
    if (!deps.storage) return;
    const stored = await deps.storage.get("metaCache");
    const cache = pruneMetaCache((stored.metaCache ?? {}) as MetaCache, deps.now());
    const selected = selectCacheEntry(cache, key);
    if (selected) selected[1].accessedAt = deps.now();
    await deps.storage.set({ metaCache: cache });
    return selected;
  });
  const cacheKey = cached?.[0] ?? key;
  const entry = cached?.[1];
  if (entry?.creditsComplete === true) {
    const credits = readStoredCredits(entry.credits);
    if (credits) return credits;
  }
  const match = entry?.match?.trusted ? entry.match : undefined;
  const title = match?.title ?? track.title;
  const artist = match?.artist ?? track.artist;
  const durationSec = match?.durationSec ?? track.durationSec;
  const mbid = await deps.musicBrainzQueue(() => searchRecordingForCredits(title, artist, durationSec, deps.fetchImpl));
  const credits = mbid ? await deps.musicBrainzQueue(() => lookupRecordingCredits(mbid, deps.fetchImpl)) : [];
  // An empty result from library values is not final: a later canonical match may find the recording.
  if (!match && !credits.length) return credits;
  await deps.cacheQueue(async () => {
    if (!deps.storage) return;
    const stored = await deps.storage.get("metaCache");
    const cache = { ...(stored.metaCache as MetaCache ?? {}) };
    const current = cache[cacheKey];
    const now = deps.now();
    // A new entry states that iTunes and MusicBrainz tags are still missing, so it is not mistaken for a legacy entry.
    cache[cacheKey] = current
      ? { ...current, accessedAt: now, credits, creditsComplete: true }
      : { checkedAt: now, accessedAt: now, tags: [], itunesComplete: false, musicBrainzComplete: false, credits, creditsComplete: true };
    await deps.storage.set({ metaCache: pruneMetaCache(cache, now) });
  });
  return credits;
}
