import { normalizeTag } from "./features";
import { isDateKey, localDateKey, oldestRetainedMonth } from "./listening-log";
import type { ListeningLogMonth, ListeningLogTrack, ListeningLogTracks } from "./listening-log";
import { radioTrackKeys } from "./radio";
import { trackKeys } from "./recommender";
import { canonicalTagNames } from "./tag-vocabulary";
import { keyGroupRoots } from "./track-groups";
import type { LibraryEntry, Track } from "./types";

/**
 * Monthly and yearly listening summaries (pure). Computed from the daily log on demand;
 * nothing here is stored. Log keys are never rewritten: duplicates of one song are merged
 * only for display, with the same identity keys the radio and library use.
 */

/** `month` is 1-12. */
export type ListeningPeriod = { kind: "month"; year: number; month: number } | { kind: "year"; year: number };

export interface ListeningSummaryInput {
  period: ListeningPeriod;
  /** Stored months by YYYY-MM. */
  months: Readonly<Record<string, ListeningLogMonth>>;
  tracks: Readonly<ListeningLogTracks>;
  library: readonly LibraryEntry[];
  /** When recording started; undefined if it never did. */
  startedAt?: number;
  now: number;
}

export interface ListeningSummaryTrack {
  /** Log keys merged into this song. */
  keys: string[];
  title: string;
  artist: string;
  tags: string[];
  plays: number;
  /** Last local date (YYYY-MM-DD) in the period with a play. */
  lastDate: string;
  /** False when the song was removed from the library; the stored snapshot is shown instead. */
  inLibrary: boolean;
  /** The current library track, when the song is still in the library. */
  track?: Track;
}

export interface ListeningSummaryRank {
  name: string;
  plays: number;
  lastDate: string;
}

export interface ListeningSummaryRange {
  startedAt?: number;
  /** Local date recording started. */
  startDate?: string;
  /** Recording started after the first day of this period. */
  partial: boolean;
  /** The whole period is before recording started (or before the retained data). */
  beforeStart: boolean;
  /** The period contains today. */
  current: boolean;
  /** The period is after today; it cannot be shown. */
  future: boolean;
  /** Oldest period that can be shown: the one containing the start date, bounded by retention. */
  earliest: ListeningPeriod;
  /** The current period; later periods cannot be shown. */
  latest: ListeningPeriod;
  canGoEarlier: boolean;
  canGoLater: boolean;
}

export interface ListeningSummary {
  period: ListeningPeriod;
  totalPlays: number;
  trackCount: number;
  artistCount: number;
  /** Library songs whose `addedAt` falls in the period. */
  addedCount: number;
  topTracks: ListeningSummaryTrack[];
  topArtists: ListeningSummaryRank[];
  topTags: ListeningSummaryRank[];
  range: ListeningSummaryRange;
}

export const LISTENING_SUMMARY_TOP = 10;

const pad = (value: number, length = 2) => String(value).padStart(length, "0");

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Period containing a timestamp (local time). */
export function listeningPeriodAt(kind: ListeningPeriod["kind"], at: number): ListeningPeriod {
  const date = new Date(at);
  return kind === "year" ? { kind, year: date.getFullYear() } : { kind, year: date.getFullYear(), month: date.getMonth() + 1 };
}

/** Sortable key: YYYY for a year, YYYY-MM for a month. */
export function listeningPeriodKey(period: ListeningPeriod): string {
  return period.kind === "year" ? pad(period.year, 4) : `${pad(period.year, 4)}-${pad(period.month)}`;
}

/** Local start (inclusive) and end (exclusive) timestamps. */
export function listeningPeriodBounds(period: ListeningPeriod): { start: number; end: number } {
  return period.kind === "year"
    ? { start: new Date(period.year, 0, 1).getTime(), end: new Date(period.year + 1, 0, 1).getTime() }
    : { start: new Date(period.year, period.month - 1, 1).getTime(), end: new Date(period.year, period.month, 1).getTime() };
}

function periodRange(input: ListeningSummaryInput): ListeningSummaryRange {
  const { period, startedAt, now } = input;
  const kind = period.kind;
  const key = listeningPeriodKey(period);
  const latest = listeningPeriodAt(kind, now);
  const oldestMonth = oldestRetainedMonth(now);
  const retained: ListeningPeriod = kind === "year" ? { kind, year: Number(oldestMonth.slice(0, 4)) }
    : { kind, year: Number(oldestMonth.slice(0, 4)), month: Number(oldestMonth.slice(5, 7)) };
  const started = startedAt === undefined ? undefined : listeningPeriodAt(kind, startedAt);
  let earliest = started && listeningPeriodKey(started) > listeningPeriodKey(retained) ? started : retained;
  if (started === undefined || listeningPeriodKey(earliest) > listeningPeriodKey(latest)) earliest = latest;
  const startDate = startedAt === undefined ? undefined : localDateKey(startedAt);
  const { start } = listeningPeriodBounds(period);
  return {
    ...(startedAt === undefined ? {} : { startedAt, startDate }),
    partial: started !== undefined && listeningPeriodKey(started) === key && startDate !== localDateKey(start),
    beforeStart: started === undefined || key < listeningPeriodKey(earliest),
    current: key === listeningPeriodKey(latest),
    future: key > listeningPeriodKey(latest),
    earliest,
    latest,
    canGoEarlier: key > listeningPeriodKey(earliest),
    canGoLater: key < listeningPeriodKey(latest),
  };
}

interface LoggedSong {
  key: string;
  plays: number;
  lastDate: string;
}

function periodPlays(input: ListeningSummaryInput): LoggedSong[] {
  const prefix = listeningPeriodKey(input.period);
  const byKey = new Map<string, LoggedSong>();
  for (const [month, days] of Object.entries(input.months)) {
    if (!month.startsWith(prefix)) continue;
    for (const [date, counts] of Object.entries(days)) {
      if (!isDateKey(date) || !date.startsWith(`${month}-`)) continue;
      for (const [key, plays] of Object.entries(counts)) {
        if (!Number.isSafeInteger(plays) || plays <= 0) continue;
        const song = byKey.get(key);
        if (song) {
          song.plays += plays;
          if (date > song.lastDate) song.lastDate = date;
        } else byKey.set(key, { key, plays, lastDate: date });
      }
    }
  }
  return [...byKey.values()].sort((a, b) => compare(a.key, b.key));
}

function snapshotKeys(key: string, snapshot: ListeningLogTrack | undefined): string[] {
  if (!snapshot || snapshot.local) return [key];
  return [...new Set([key, ...trackKeys({ id: key, title: snapshot.title, artist: snapshot.artist, tags: snapshot.tags })])];
}

function rank(items: Map<string, ListeningSummaryRank>): ListeningSummaryRank[] {
  return [...items.values()]
    .sort((a, b) => b.plays - a.plays || compare(b.lastDate, a.lastDate) || compare(a.name, b.name))
    .slice(0, LISTENING_SUMMARY_TOP);
}

function addRank(items: Map<string, ListeningSummaryRank>, key: string, name: string, plays: number, lastDate: string) {
  const item = items.get(key);
  if (!item) items.set(key, { name, plays, lastDate });
  else {
    item.plays += plays;
    if (lastDate > item.lastDate) item.lastDate = lastDate;
  }
}

export function summarizeListening(input: ListeningSummaryInput): ListeningSummary {
  const libraryByKey = new Map<string, LibraryEntry>();
  for (const entry of input.library) {
    for (const key of radioTrackKeys(entry.track, entry.aliasKeys)) if (!libraryByKey.has(key)) libraryByKey.set(key, entry);
  }

  // Merge log keys of the same song for display.
  const logged = periodPlays(input).map(song => {
    const entry = libraryByKey.get(song.key);
    return { ...song, entry, keys: entry ? radioTrackKeys(entry.track, entry.aliasKeys) : snapshotKeys(song.key, input.tracks[song.key]) };
  });
  const roots = keyGroupRoots(logged.map(song => song.keys));
  const groups = new Map<number, typeof logged>();
  logged.forEach((song, index) => {
    const members = groups.get(roots[index]);
    if (members) members.push(song);
    else groups.set(roots[index], [song]);
  });

  const songs: ListeningSummaryTrack[] = [];
  for (const members of groups.values()) {
    const plays = members.reduce((sum, song) => sum + song.plays, 0);
    const lastDate = members.reduce((last, song) => song.lastDate > last ? song.lastDate : last, "");
    // Prefer the current library data; otherwise the snapshot of the most played key.
    const ordered = [...members].sort((a, b) => b.plays - a.plays || compare(a.key, b.key));
    const listed = ordered.find(song => song.entry);
    const snapshot = ordered.map(song => input.tracks[song.key]).find(item => item !== undefined);
    const display = listed?.entry?.track ?? snapshot;
    songs.push({
      keys: members.map(song => song.key),
      title: display?.title ?? "",
      artist: display?.artist ?? "",
      tags: [...(display?.tags ?? [])],
      plays,
      lastDate,
      inLibrary: listed !== undefined,
      ...(listed?.entry ? { track: listed.entry.track } : {}),
    });
  }
  songs.sort((a, b) => b.plays - a.plays || compare(b.lastDate, a.lastDate) || compare(a.title, b.title) || compare(a.keys[0], b.keys[0]));

  const artists = new Map<string, ListeningSummaryRank>();
  const tags = new Map<string, ListeningSummaryRank>();
  for (const song of songs) {
    const artistKey = normalizeTag(song.artist);
    // Same normalization as the radio's artist spacing; unknown artists are not ranked.
    if (artistKey) addRank(artists, artistKey, song.artist.trim(), song.plays, song.lastDate);
    for (const tag of new Set(song.tags.flatMap(canonicalTagNames))) {
      if (tag) addRank(tags, tag, tag, song.plays, song.lastDate);
    }
  }

  const { start, end } = listeningPeriodBounds(input.period);
  const added = input.library.filter(entry => entry.addedAt >= start && entry.addedAt < end);
  const addedRoots = keyGroupRoots(added.map(entry => radioTrackKeys(entry.track, entry.aliasKeys)));

  return {
    period: input.period,
    totalPlays: songs.reduce((sum, song) => sum + song.plays, 0),
    trackCount: songs.length,
    artistCount: artists.size,
    addedCount: new Set(addedRoots).size,
    topTracks: songs.slice(0, LISTENING_SUMMARY_TOP),
    topArtists: rank(artists),
    topTags: rank(tags),
    range: periodRange(input),
  };
}
