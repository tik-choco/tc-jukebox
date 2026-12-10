import type { LyricsReadingKind, LyricsTranslationLanguage, LyricsTranslationLine } from "./lyrics-translation";
import { LYRICS_TRANSLATION_RESULT_MAX } from "./lyrics-translation";
import { isStorageQuotaError } from "./storage";

/** Results live under this key only. The original lyrics are never stored, only the sent-line hash. */
export const LYRICS_TRANSLATION_CACHE_KEY = "lyricsTranslationCache";
export const LYRICS_TRANSLATION_CACHE_TTL = 30 * 24 * 60 * 60 * 1000;
export const LYRICS_TRANSLATION_CACHE_MAX_ENTRIES = 100;
export const LYRICS_TRANSLATION_CACHE_MAX_BYTES = 2 * 1024 * 1024;

export interface LyricsTranslationCacheEntry { at: number; accessedAt: number; lines: LyricsTranslationLine[] }
export type LyricsTranslationCache = Record<string, LyricsTranslationCacheEntry>;

export interface LyricsTranslationStorage {
  get(keys: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

const KEY_PATTERN = /^[0-9a-f]{64}:(?:ja|en|zh-CN):(?:hiragana|pinyin|romaja|none)$/;

/** SHA-256 of the sent lines in number order, plus the display language and reading. The model is not part of it. */
export async function lyricsTranslationCacheKey(
  lines: readonly string[], uiLanguage: LyricsTranslationLanguage, readingKind: LyricsReadingKind | undefined,
): Promise<string> {
  // Sent lines never contain line breaks, so joining with one is unambiguous.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(lines.join("\n")));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hash}:${uiLanguage}:${readingKind ?? "none"}`;
}

function validText(value: unknown): boolean {
  return value === undefined || typeof value === "string" && value.length > 0
    && Array.from(value).length <= LYRICS_TRANSLATION_RESULT_MAX;
}

function validLines(value: unknown): value is LyricsTranslationLine[] {
  if (!Array.isArray(value) || !value.length) return false;
  const seen = new Set<number>();
  return value.every(line => {
    if (!line || typeof line !== "object" || Array.isArray(line)) return false;
    const { i, t, r, ...rest } = line as Record<string, unknown>;
    if (Object.keys(rest).length || typeof i !== "number" || !Number.isInteger(i) || i < 0 || seen.has(i)) return false;
    seen.add(i);
    return validText(t) && validText(r) && (t !== undefined || r !== undefined);
  });
}

function validEntry(value: unknown, now: number): value is LyricsTranslationCacheEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { at, accessedAt, lines } = value as Record<string, unknown>;
  return typeof at === "number" && Number.isFinite(at) && at <= now && now - at < LYRICS_TRANSLATION_CACHE_TTL
    && typeof accessedAt === "number" && Number.isFinite(accessedAt) && validLines(lines);
}

/** Drop broken and expired entries, then keep the most recently used ones within the count and size limits. */
export function pruneLyricsTranslationCache(raw: unknown, now: number): LyricsTranslationCache {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries = Object.entries(raw as Record<string, unknown>)
    .filter((pair): pair is [string, LyricsTranslationCacheEntry] => KEY_PATTERN.test(pair[0]) && validEntry(pair[1], now))
    .sort(([, a], [, b]) => b.accessedAt - a.accessedAt);
  const result: LyricsTranslationCache = {};
  const encoder = new TextEncoder();
  let size = 2;
  let count = 0;
  for (const [key, value] of entries) {
    const entry: LyricsTranslationCacheEntry = {
      at: value.at, accessedAt: Math.min(value.accessedAt, now),
      lines: value.lines.map(({ i, t, r }) => ({ i, ...t !== undefined ? { t } : {}, ...r !== undefined ? { r } : {} })),
    };
    const bytes = encoder.encode(JSON.stringify({ [key]: entry })).length;
    if (size + bytes > LYRICS_TRANSLATION_CACHE_MAX_BYTES) continue;
    result[key] = entry;
    size += bytes;
    if (++count === LYRICS_TRANSLATION_CACHE_MAX_ENTRIES) break;
  }
  return result;
}

/** A hit rewrites the cache to refresh its access time only when the stored time is at least this old. */
export const LYRICS_TRANSLATION_ACCESS_REFRESH = 60 * 60 * 1000;

/**
 * Keep exactly one instance, in the background service worker. Writes are serialized within the instance, and
 * each write reads the latest copy right before it and merges into it. `clear` advances a generation, so a get or
 * put that started before it never writes the erased results back. Callers that erase storage some other way
 * (such as `chrome.storage.local.clear`) must call `clear` as well, so that pending writes are dropped.
 */
export function createLyricsTranslationCache(options: {
  storage?: LyricsTranslationStorage; now?: () => number;
} = {}) {
  const storage = () => options.storage ?? chrome.storage.local as unknown as LyricsTranslationStorage;
  const now = options.now ?? Date.now;
  let writes: Promise<unknown> = Promise.resolve();
  let generation = 0;
  /** Read, change and write the cache one call at a time. */
  function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = writes.catch(() => {}).then(operation);
    writes = result;
    return result;
  }
  async function read() {
    const stored = await storage().get(LYRICS_TRANSLATION_CACHE_KEY);
    return { raw: stored[LYRICS_TRANSLATION_CACHE_KEY], cache: pruneLyricsTranslationCache(stored[LYRICS_TRANSLATION_CACHE_KEY], now()) };
  }
  /** Re-read the latest copy and write the change, unless the cache was cleared since `expected`. */
  async function update(expected: number, change: (cache: LyricsTranslationCache, raw: unknown) => LyricsTranslationCache | undefined) {
    if (expected !== generation) return;
    const { raw, cache } = await read();
    if (expected !== generation) return;
    const next = change(cache, raw);
    if (!next) return;
    try {
      await storage().set({ [LYRICS_TRANSLATION_CACHE_KEY]: next });
    } catch (error) {
      // The cache is optional; a full storage area simply keeps the old copy.
      if (!isStorageQuotaError(error)) throw error;
    }
  }
  return {
    /** A hit refreshes its access time when the stored one is an hour old or more. */
    get(key: string): Promise<LyricsTranslationLine[] | undefined> {
      const expected = generation;
      return serialized(async () => {
        if (expected !== generation) return;
        const { cache } = await read();
        const entry = cache[key];
        if (!entry || expected !== generation) return;
        if (now() - entry.accessedAt >= LYRICS_TRANSLATION_ACCESS_REFRESH) {
          await update(expected, latest => latest[key]
            ? pruneLyricsTranslationCache({ ...latest, [key]: { ...latest[key], accessedAt: now() } }, now()) : undefined);
        }
        return entry.lines;
      });
    },
    put(key: string, lines: readonly LyricsTranslationLine[]): Promise<void> {
      const expected = generation;
      const copy = [...lines];
      return serialized(async () => {
        if (!KEY_PATTERN.test(key) || !validLines(copy)) return;
        await update(expected, latest => {
          const time = now();
          return pruneLyricsTranslationCache({ ...latest, [key]: { at: time, accessedAt: time, lines: copy } }, time);
        });
      });
    },
    prune(): Promise<void> {
      const expected = generation;
      return serialized(() => update(expected, (cache, raw) =>
        raw !== undefined && JSON.stringify(cache) !== JSON.stringify(raw) ? cache : undefined));
    },
    clear(): Promise<void> {
      generation++;
      return serialized(() => storage().remove([LYRICS_TRANSLATION_CACHE_KEY]));
    },
  };
}
