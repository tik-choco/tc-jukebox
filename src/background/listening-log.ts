import {
  addListeningPlay, isListeningLogKey, LISTENING_LOG_META_KEY, LISTENING_LOG_TRACKS_KEY, LISTENING_LOG_VERSION,
  listeningLogMonthKey, localDateKey, localMonthKey, partitionRetainedMonths, readListeningLogMeta, readListeningLogMonth,
  readListeningLogTracks, referencedListeningTracks,
} from "../core/listening-log";
import type { ListeningLogMeta, ListeningLogMonth, ListeningLogTrack, ListeningLogTracks } from "../core/listening-log";
import type { Track } from "../core/types";

/** Tags kept per snapshot. */
export const LISTENING_LOG_MAX_TAGS = 8;
/** Above this total local storage use, plays are no longer logged (chrome.storage.local holds 10 MB). */
export const LISTENING_LOG_MAX_STORAGE_BYTES = 8 * 1024 * 1024;
/** Storage use is checked at most once per minute. */
export const LISTENING_LOG_USAGE_CHECK_MS = 60_000;

function sameSnapshot(stored: ListeningLogTrack | undefined, next: ListeningLogTrack): boolean {
  return !!stored && stored.title === next.title && stored.artist === next.artist && stored.local === next.local
    && stored.tags.length === next.tags.length && stored.tags.every((tag, at) => tag === next.tags[at]);
}

export interface ListeningLogData {
  meta?: ListeningLogMeta;
  tracks: ListeningLogTracks;
  /** Stored months by YYYY-MM. */
  months: Record<string, ListeningLogMonth>;
}

/**
 * The single writer of the on-device listening log. Every write runs in one queue, so concurrent
 * counts are never lost. Counting and pruning never throw: a failed write is dropped silently and
 * never affects playback or play counts.
 */
export function createListeningLog(options: {
  storage: Pick<chrome.storage.StorageArea, "get" | "set" | "remove"> & Partial<Pick<chrome.storage.StorageArea, "getBytesInUse">>;
  /** The listening log setting; when off, plays are not counted and stored data is kept. */
  enabled(): boolean;
  now?: () => number;
}) {
  const { storage } = options;
  const now = options.now ?? Date.now;
  let generation = 0;
  let suspended = false;
  let queue: Promise<void> = Promise.resolve();
  let usage: { at: number; full: boolean } | undefined;

  /** Whether local storage is too full for the log; checked at most once per interval. */
  async function storageFull(at: number): Promise<boolean> {
    if (!storage.getBytesInUse) return false;
    if (usage && at >= usage.at && at - usage.at < LISTENING_LOG_USAGE_CHECK_MS) return usage.full;
    const bytes = await storage.getBytesInUse(null);
    usage = { at, full: bytes > LISTENING_LOG_MAX_STORAGE_BYTES };
    return usage.full;
  }

  function serialize<T>(task: (isCurrent: () => boolean) => Promise<T>): Promise<T | undefined> {
    const queued = generation;
    const isCurrent = () => queued === generation;
    const result = queue.then(() => isCurrent() ? task(isCurrent) : undefined);
    queue = result.then(() => undefined, () => undefined);
    return result;
  }

  async function readMonths(months: readonly string[]): Promise<Record<string, ListeningLogMonth>> {
    if (!months.length) return {};
    const keys = months.map(listeningLogMonthKey);
    const stored = await storage.get(keys);
    return Object.fromEntries(months.map((month, at) => [month, readListeningLogMonth(stored[keys[at]], month)]));
  }

  /** Adds one play of `track` on today's local date. Call wherever a library play count increases. */
  function count(track: Track): Promise<void> {
    try {
      if (suspended || !track.id || !options.enabled()) return Promise.resolve();
      const at = now();
      const key = track.id;
      const snapshot: ListeningLogTrack = { title: track.title, artist: track.artist,
        tags: track.tags.slice(0, LISTENING_LOG_MAX_TAGS), ...(track.localAudioId !== undefined ? { local: true } : {}) };
      return serialize(async isCurrent => {
        // The log must never make the user's own data fail to save.
        if (suspended || await storageFull(at)) return;
        const month = localMonthKey(at);
        const monthKey = listeningLogMonthKey(month);
        const stored = await storage.get([LISTENING_LOG_META_KEY, LISTENING_LOG_TRACKS_KEY, monthKey]);
        const storedMeta = readListeningLogMeta(stored[LISTENING_LOG_META_KEY]);
        const meta = storedMeta ?? { version: LISTENING_LOG_VERSION, startedAt: at, months: [] };
        const { kept, expired } = partitionRetainedMonths([...new Set([...meta.months, month])].sort(), at);
        const current = addListeningPlay(readListeningLogMonth(stored[monthKey], month), localDateKey(at), key);
        const storedTracks = readListeningLogTracks(stored[LISTENING_LOG_TRACKS_KEY]);
        let tracks = sameSnapshot(storedTracks[key], snapshot) ? storedTracks : { ...storedTracks, [key]: snapshot };
        if (expired.length) {
          const others = await readMonths(kept.filter(item => item !== month));
          tracks = referencedListeningTracks(tracks, [current, ...Object.values(others)]);
        }
        if (!isCurrent() || suspended) return;
        const nextMeta: ListeningLogMeta = { ...meta, months: kept };
        const metaChanged = !storedMeta || storedMeta.startedAt !== nextMeta.startedAt
          || storedMeta.months.join() !== nextMeta.months.join();
        await storage.set({ [monthKey]: current,
          ...(tracks !== storedTracks ? { [LISTENING_LOG_TRACKS_KEY]: tracks } : {}),
          ...(metaChanged ? { [LISTENING_LOG_META_KEY]: nextMeta } : {}) });
        if (expired.length) await storage.remove(expired.map(listeningLogMonthKey));
      }).then(() => undefined, () => undefined);
    } catch {
      return Promise.resolve();
    }
  }

  /** Removes months before last year's January and snapshots no longer referenced. */
  function prune(): Promise<void> {
    return serialize(async isCurrent => {
      const stored = await storage.get([LISTENING_LOG_META_KEY]);
      const meta = readListeningLogMeta(stored[LISTENING_LOG_META_KEY]);
      if (!meta) return;
      const { kept, expired } = partitionRetainedMonths(meta.months, now());
      if (!expired.length) return;
      const months = await readMonths(kept);
      const tracks = referencedListeningTracks(
        readListeningLogTracks((await storage.get([LISTENING_LOG_TRACKS_KEY]))[LISTENING_LOG_TRACKS_KEY]), Object.values(months));
      if (!isCurrent()) return;
      await storage.set({ [LISTENING_LOG_TRACKS_KEY]: tracks, [LISTENING_LOG_META_KEY]: { ...meta, months: kept } satisfies ListeningLogMeta });
      await storage.remove(expired.map(listeningLogMonthKey));
    }).then(() => undefined, () => undefined);
  }

  /** Reads the whole log for summaries. */
  async function read(): Promise<ListeningLogData> {
    const data = await serialize(async () => {
      const stored = await storage.get([LISTENING_LOG_META_KEY, LISTENING_LOG_TRACKS_KEY]);
      const meta = readListeningLogMeta(stored[LISTENING_LOG_META_KEY]);
      return { meta, tracks: readListeningLogTracks(stored[LISTENING_LOG_TRACKS_KEY]), months: await readMonths(meta?.months ?? []) };
    });
    return data ?? { tracks: {}, months: {} };
  }

  /** Erases every log key and restarts recording from now. Pending counts are dropped. */
  async function clear(): Promise<void> {
    generation++;
    await serialize(async () => {
      const keys = Object.keys(await storage.get(null)).filter(isListeningLogKey);
      if (keys.length) await storage.remove(keys);
      await storage.set({ [LISTENING_LOG_META_KEY]: { version: LISTENING_LOG_VERSION, startedAt: now(), months: [] } satisfies ListeningLogMeta });
    });
  }

  /** Drops queued writes, for example while all extension data is being erased. */
  function reset(): void {
    generation++;
  }

  /** Stops accepting counts and drops queued ones until `resume`. */
  function suspend(): Promise<void> {
    suspended = true;
    generation++;
    return queue;
  }

  /** Accepts counts again; with the setting on, recording restarts now (after all data was erased). */
  async function resume(): Promise<void> {
    suspended = false;
    usage = undefined;
    if (!options.enabled()) return;
    await serialize(async () => {
      if (readListeningLogMeta((await storage.get([LISTENING_LOG_META_KEY]))[LISTENING_LOG_META_KEY])) return;
      await storage.set({ [LISTENING_LOG_META_KEY]: { version: LISTENING_LOG_VERSION, startedAt: now(), months: [] } satisfies ListeningLogMeta });
    }).catch(() => undefined);
  }

  return { count, prune, read, clear, reset, suspend, resume, idle: () => queue };
}

export type ListeningLog = ReturnType<typeof createListeningLog>;
