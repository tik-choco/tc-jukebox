/**
 * On-device listening log (pure helpers). One chrome.storage.local key per month holds
 * `{ [YYYY-MM-DD]: { [trackKey]: count } }`; a separate snapshot table keeps each logged
 * track's title, artist and tags, and a meta key keeps the start time and the stored months.
 * Dates are the device's local calendar dates at the time of counting.
 */

/** Every listening log storage key starts with this prefix. No other key may use it. */
export const LISTENING_LOG_PREFIX = "listeningLog";
export const LISTENING_LOG_META_KEY = "listeningLogMeta";
export const LISTENING_LOG_TRACKS_KEY = "listeningLogTracks";
export const LISTENING_LOG_VERSION = 1;

/** Counts per local date (YYYY-MM-DD), then per track key. */
export type ListeningLogMonth = Record<string, Record<string, number>>;

/** Fallback display data for a logged track, used once it is no longer in the library. */
export interface ListeningLogTrack {
  title: string;
  artist: string;
  tags: string[];
  /** Local audio (AI) track: identified by its key only. */
  local?: true;
}

export type ListeningLogTracks = Record<string, ListeningLogTrack>;

export interface ListeningLogMeta {
  version: typeof LISTENING_LOG_VERSION;
  /** When recording started (or was last erased). */
  startedAt: number;
  /** Stored months (YYYY-MM), ascending. */
  months: string[];
}

const monthPattern = /^(\d{4})-(0[1-9]|1[0-2])$/;
const datePattern = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function isListeningLogKey(key: string): boolean {
  return key.startsWith(LISTENING_LOG_PREFIX);
}

export function listeningLogMonthKey(month: string): string {
  return `${LISTENING_LOG_PREFIX}:${month}`;
}

const pad = (value: number, length = 2) => String(value).padStart(length, "0");

/** Local calendar date (YYYY-MM-DD) of a timestamp. */
export function localDateKey(at: number): string {
  const date = new Date(at);
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local calendar month (YYYY-MM) of a timestamp. */
export function localMonthKey(at: number): string {
  return localDateKey(at).slice(0, 7);
}

export function isMonthKey(value: string): boolean {
  return monthPattern.test(value);
}

export function isDateKey(value: string): boolean {
  return datePattern.test(value);
}

/** Oldest month kept: January of the previous calendar year (local time). */
export function oldestRetainedMonth(now: number): string {
  return `${pad(new Date(now).getFullYear() - 1, 4)}-01`;
}

const dictionary = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** Drops malformed dates, keys and counts instead of failing. */
export function readListeningLogMonth(value: unknown, month?: string): ListeningLogMonth {
  const result: ListeningLogMonth = {};
  if (!dictionary(value)) return result;
  for (const [date, tracks] of Object.entries(value)) {
    if (!isDateKey(date) || month !== undefined && !date.startsWith(`${month}-`) || !dictionary(tracks)) continue;
    const day: Record<string, number> = {};
    for (const [key, plays] of Object.entries(tracks)) if (key && count(plays)) day[key] = plays;
    if (Object.keys(day).length) result[date] = day;
  }
  return result;
}

export function readListeningLogTracks(value: unknown): ListeningLogTracks {
  const result: ListeningLogTracks = {};
  if (!dictionary(value)) return result;
  for (const [key, item] of Object.entries(value)) {
    if (!key || !dictionary(item) || typeof item.title !== "string" || typeof item.artist !== "string"
      || !Array.isArray(item.tags)) continue;
    result[key] = { title: item.title, artist: item.artist, tags: item.tags.filter((tag): tag is string => typeof tag === "string"),
      ...(item.local === true ? { local: true } : {}) };
  }
  return result;
}

export function readListeningLogMeta(value: unknown): ListeningLogMeta | undefined {
  if (!dictionary(value) || value.version !== LISTENING_LOG_VERSION || typeof value.startedAt !== "number"
    || !Number.isFinite(value.startedAt) || value.startedAt < 0 || !Array.isArray(value.months)) return;
  const months = [...new Set(value.months.filter((month): month is string => typeof month === "string" && isMonthKey(month)))].sort();
  return { version: LISTENING_LOG_VERSION, startedAt: value.startedAt, months };
}

/** Returns a new month with one more play of `key` on `date`. */
export function addListeningPlay(month: ListeningLogMonth, date: string, key: string): ListeningLogMonth {
  const day = month[date] ?? {};
  return { ...month, [date]: { ...day, [key]: (day[key] ?? 0) + 1 } };
}

/** Splits stored months into those kept and those older than the retention window. */
export function partitionRetainedMonths(months: readonly string[], now: number): { kept: string[]; expired: string[] } {
  const oldest = oldestRetainedMonth(now);
  return { kept: months.filter(month => month >= oldest), expired: months.filter(month => month < oldest) };
}

/** Snapshot entries still referenced by any of the given months. */
export function referencedListeningTracks(tracks: ListeningLogTracks, months: readonly ListeningLogMonth[]): ListeningLogTracks {
  const used = new Set<string>();
  for (const month of months) for (const day of Object.values(month)) for (const key of Object.keys(day)) used.add(key);
  return Object.fromEntries(Object.entries(tracks).filter(([key]) => used.has(key)));
}
