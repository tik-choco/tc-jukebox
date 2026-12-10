import { describe, expect, it, vi } from "vitest";
import {
  isListeningLogKey, LISTENING_LOG_META_KEY, LISTENING_LOG_TRACKS_KEY, localDateKey, oldestRetainedMonth,
  partitionRetainedMonths, readListeningLogMeta, readListeningLogMonth,
} from "../src/core/listening-log";
import { createListeningLog, LISTENING_LOG_MAX_STORAGE_BYTES } from "../src/background/listening-log";
import { readLocal } from "../src/shared/storage";
import type { Track } from "../src/core/types";

const track = (id: string, extra: Partial<Track> = {}): Track =>
  ({ id: `yt:${id}`, youtubeId: id, title: `Title ${id}`, artist: `Artist ${id}`, tags: ["rock"], ...extra });

function memoryStorage(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = structuredClone(initial);
  const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  const storage = {
    data,
    get: vi.fn(async (keys?: string | string[] | null) => {
      await tick();
      const names = keys === null || keys === undefined ? Object.keys(data) : Array.isArray(keys) ? keys : [keys];
      return structuredClone(Object.fromEntries(names.filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]])));
    }),
    set: vi.fn(async (values: Record<string, unknown>) => {
      await tick();
      Object.assign(data, structuredClone(values));
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      await tick();
      for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
    }),
  };
  return storage;
}

function setup(options: { now: number; enabled?: boolean; initial?: Record<string, unknown>; bytesInUse?: () => number }) {
  const storage = Object.assign(memoryStorage(options.initial),
    options.bytesInUse ? { getBytesInUse: vi.fn(async () => options.bytesInUse!()) } : {});
  let now = options.now;
  let enabled = options.enabled ?? true;
  const log = createListeningLog({ storage: storage as unknown as chrome.storage.StorageArea, enabled: () => enabled, now: () => now });
  return { storage, log, setNow: (value: number) => { now = value; }, setEnabled: (value: boolean) => { enabled = value; } };
}

describe("listening log format", () => {
  it("uses the device's local calendar date at the boundary of a day and a year", () => {
    expect(localDateKey(new Date(2026, 11, 31, 23, 59, 59, 999).getTime())).toBe("2026-12-31");
    expect(localDateKey(new Date(2027, 0, 1, 0, 0, 0, 0).getTime())).toBe("2027-01-01");
    expect(localDateKey(new Date(2026, 1, 28, 0, 0).getTime())).toBe("2026-02-28");
  });

  it("keeps this year and the previous calendar year only", () => {
    const now = new Date(2027, 0, 1, 0, 0).getTime();
    expect(oldestRetainedMonth(now)).toBe("2026-01");
    expect(partitionRetainedMonths(["2025-11", "2025-12", "2026-01", "2027-01"], now))
      .toEqual({ kept: ["2026-01", "2027-01"], expired: ["2025-11", "2025-12"] });
  });

  it("drops malformed stored values instead of failing", () => {
    expect(readListeningLogMonth({ "2026-12-01": { "yt:dummyVid001": 2, "": 1, "yt:dummyVid002": -1, "yt:dummyVid003": 1.5 },
      "2026-11-30": { "yt:dummyVid001": 1 }, nope: {} }, "2026-12")).toEqual({ "2026-12-01": { "yt:dummyVid001": 2 } });
    expect(readListeningLogMeta({ version: 2, startedAt: 1, months: [] })).toBeUndefined();
    expect(readListeningLogMeta({ version: 1, startedAt: 1, months: ["2026-12", "bad", "2026-01", "2026-12"] }))
      .toEqual({ version: 1, startedAt: 1, months: ["2026-01", "2026-12"] });
  });

  it("names every log key with one prefix", () => {
    expect([LISTENING_LOG_META_KEY, LISTENING_LOG_TRACKS_KEY, "listeningLog:2026-12"].every(isListeningLogKey)).toBe(true);
    expect(["library", "settings", "lyricsCache"].some(isListeningLogKey)).toBe(false);
  });
});

describe("listening log isolation", () => {
  it("reads the same LocalData with or without listening log keys in storage", async () => {
    const base = { library: [{ track: track("dummyVid001"), liked: false, disliked: false, shared: false, plays: 1, skips: 0, addedAt: 1 }] };
    const withLog = { ...base,
      [LISTENING_LOG_META_KEY]: { version: 1, startedAt: 1, months: ["2026-12"] },
      [LISTENING_LOG_TRACKS_KEY]: { "yt:dummyVid001": { title: "Title dummyVid001", artist: "Artist dummyVid001", tags: [] } },
      "listeningLog:2026-12": { "2026-12-10": { "yt:dummyVid001": 1 } } };
    const read = async (stored: Record<string, unknown>) => {
      vi.stubGlobal("chrome", { storage: { local: { get: async () => structuredClone(stored), set: vi.fn(), remove: vi.fn() } } });
      try { return await readLocal(); } finally { vi.unstubAllGlobals(); }
    };
    expect(await read(withLog)).toEqual(await read(base));
  });
});

describe("listening log writer", () => {
  const december = new Date(2026, 11, 10, 12, 0).getTime();

  it("counts two concurrent plays as two", async () => {
    const { storage, log } = setup({ now: december });
    await Promise.all([log.count(track("dummyVid001")), log.count(track("dummyVid001"))]);
    expect(storage.data["listeningLog:2026-12"]).toEqual({ "2026-12-10": { "yt:dummyVid001": 2 } });
    expect(storage.data[LISTENING_LOG_TRACKS_KEY]).toEqual({ "yt:dummyVid001": { title: "Title dummyVid001", artist: "Artist dummyVid001", tags: ["rock"] } });
    expect(storage.data[LISTENING_LOG_META_KEY]).toEqual({ version: 1, startedAt: december, months: ["2026-12"] });
  });

  it("records the local date of each count and keeps the first start time", async () => {
    const { storage, log, setNow } = setup({ now: new Date(2026, 11, 31, 23, 59).getTime() });
    await log.count(track("dummyVid001"));
    setNow(new Date(2027, 0, 1, 0, 1).getTime());
    await log.count(track("dummyVid001"));
    expect(storage.data["listeningLog:2026-12"]).toEqual({ "2026-12-31": { "yt:dummyVid001": 1 } });
    expect(storage.data["listeningLog:2027-01"]).toEqual({ "2027-01-01": { "yt:dummyVid001": 1 } });
    expect(storage.data[LISTENING_LOG_META_KEY]).toMatchObject({ startedAt: new Date(2026, 11, 31, 23, 59).getTime(), months: ["2026-12", "2027-01"] });
  });

  it("marks a local audio track so it is identified by its key only", async () => {
    const { storage, log } = setup({ now: december });
    await log.count({ id: "dummy-ai-song", localAudioId: "dummy-ai-song", title: "Song", artist: "", tags: [] });
    expect(storage.data[LISTENING_LOG_TRACKS_KEY]).toEqual({ "dummy-ai-song": { title: "Song", artist: "", tags: [], local: true } });
  });

  it("does not record while the setting is off and keeps what was stored", async () => {
    const { storage, log, setEnabled } = setup({ now: december });
    await log.count(track("dummyVid001"));
    setEnabled(false);
    await log.count(track("dummyVid001"));
    await log.count(track("dummyVid002"));
    expect(storage.data["listeningLog:2026-12"]).toEqual({ "2026-12-10": { "yt:dummyVid001": 1 } });
    expect(Object.keys(storage.data[LISTENING_LOG_TRACKS_KEY] as object)).toEqual(["yt:dummyVid001"]);
  });

  it("drops a failed write silently and keeps counting afterwards", async () => {
    const { storage, log } = setup({ now: december });
    storage.set.mockRejectedValueOnce(new Error("QUOTA_BYTES quota exceeded"));
    await expect(log.count(track("dummyVid001"))).resolves.toBeUndefined();
    await log.count(track("dummyVid001"));
    expect(storage.data["listeningLog:2026-12"]).toEqual({ "2026-12-10": { "yt:dummyVid001": 1 } });
  });

  it("deletes the year before last and its unreferenced snapshots when the year changes", async () => {
    const initial = {
      [LISTENING_LOG_META_KEY]: { version: 1, startedAt: 1, months: ["2025-12", "2026-12"] },
      [LISTENING_LOG_TRACKS_KEY]: {
        "yt:dummyVid001": { title: "Old", artist: "A", tags: [] },
        "yt:dummyVid002": { title: "Kept", artist: "B", tags: [] },
      },
      "listeningLog:2025-12": { "2025-12-31": { "yt:dummyVid001": 3 } },
      "listeningLog:2026-12": { "2026-12-01": { "yt:dummyVid002": 1 } },
    };
    const { storage, log } = setup({ now: new Date(2027, 0, 1, 0, 0).getTime(), initial });
    await log.count(track("dummyVid003"));
    expect(storage.data["listeningLog:2025-12"]).toBeUndefined();
    expect(storage.data["listeningLog:2026-12"]).toEqual(initial["listeningLog:2026-12"]);
    expect(Object.keys(storage.data[LISTENING_LOG_TRACKS_KEY] as object).sort()).toEqual(["yt:dummyVid002", "yt:dummyVid003"]);
    expect(storage.data[LISTENING_LOG_META_KEY]).toMatchObject({ startedAt: 1, months: ["2026-12", "2027-01"] });
  });

  it("prunes at startup even while the setting is off", async () => {
    const initial = {
      [LISTENING_LOG_META_KEY]: { version: 1, startedAt: 1, months: ["2025-06", "2026-03"] },
      [LISTENING_LOG_TRACKS_KEY]: { "yt:dummyVid001": { title: "Old", artist: "A", tags: [] }, "yt:dummyVid002": { title: "Kept", artist: "B", tags: [] } },
      "listeningLog:2025-06": { "2025-06-01": { "yt:dummyVid001": 1 } },
      "listeningLog:2026-03": { "2026-03-01": { "yt:dummyVid002": 1 } },
    };
    const { storage, log } = setup({ now: new Date(2027, 1, 1).getTime(), enabled: false, initial });
    await log.prune();
    expect(Object.keys(storage.data).sort()).toEqual([LISTENING_LOG_META_KEY, LISTENING_LOG_TRACKS_KEY, "listeningLog:2026-03"].sort());
    expect(storage.data[LISTENING_LOG_TRACKS_KEY]).toEqual({ "yt:dummyVid002": { title: "Kept", artist: "B", tags: [] } });
    const untouched = setup({ now: new Date(2026, 5, 1).getTime(), initial });
    await untouched.log.prune();
    expect(untouched.storage.set).not.toHaveBeenCalled();
  });

  it("erases every log key, restarts the start time and drops a count queued before the erase", async () => {
    const { storage, log, setNow } = setup({ now: december, initial: { library: [], "listeningLog:2024-01": {} } });
    await log.count(track("dummyVid001"));
    setNow(december + 60_000);
    const pending = log.count(track("dummyVid002"));
    await log.clear();
    await pending;
    expect(storage.data).toEqual({ library: [], [LISTENING_LOG_META_KEY]: { version: 1, startedAt: december + 60_000, months: [] } });
    await log.count(track("dummyVid003"));
    expect(storage.data[LISTENING_LOG_META_KEY]).toMatchObject({ startedAt: december + 60_000, months: ["2026-12"] });
    expect(await log.read()).toEqual({
      meta: { version: 1, startedAt: december + 60_000, months: ["2026-12"] },
      tracks: { "yt:dummyVid003": { title: "Title dummyVid003", artist: "Artist dummyVid003", tags: ["rock"] } },
      months: { "2026-12": { "2026-12-10": { "yt:dummyVid003": 1 } } },
    });
  });

  it("writes the snapshot only when it is new or changed, the meta only when it changes, and at most 8 tags", async () => {
    const { storage, log } = setup({ now: december });
    const tags = Array.from({ length: 12 }, (_, index) => `tag${index}`);
    await log.count(track("dummyVid001", { tags }));
    expect((storage.data[LISTENING_LOG_TRACKS_KEY] as Record<string, { tags: string[] }>)["yt:dummyVid001"].tags).toEqual(tags.slice(0, 8));
    storage.set.mockClear();
    await log.count(track("dummyVid001", { tags }));
    expect(storage.set.mock.calls.map(([values]) => Object.keys(values))).toEqual([["listeningLog:2026-12"]]);
    storage.set.mockClear();
    await log.count(track("dummyVid001", { tags, title: "Renamed" }));
    expect(storage.set.mock.calls.map(([values]) => Object.keys(values).sort())).toEqual([["listeningLog:2026-12", LISTENING_LOG_TRACKS_KEY].sort()]);
    expect(storage.data["listeningLog:2026-12"]).toEqual({ "2026-12-10": { "yt:dummyVid001": 3 } });
  });

  it("stops logging silently above 8 MB of local storage, checking the usage at most once a minute", async () => {
    let bytes = LISTENING_LOG_MAX_STORAGE_BYTES + 1;
    const { storage, log, setNow } = setup({ now: december, bytesInUse: () => bytes });
    await expect(log.count(track("dummyVid001"))).resolves.toBeUndefined();
    bytes = 1;
    setNow(december + 59_999);
    await log.count(track("dummyVid001"));
    expect(storage.getBytesInUse).toHaveBeenCalledOnce();
    expect(storage.getBytesInUse).toHaveBeenCalledWith(null);
    expect(storage.data).toEqual({});
    setNow(december + 60_000);
    await log.count(track("dummyVid001"));
    await log.count(track("dummyVid001"));
    expect(storage.getBytesInUse).toHaveBeenCalledTimes(2);
    expect(storage.data["listeningLog:2026-12"]).toEqual({ "2026-12-10": { "yt:dummyVid001": 2 } });
  });

  it("never throws, even when the setting cannot be read", async () => {
    const storage = memoryStorage();
    const log = createListeningLog({ storage: storage as unknown as chrome.storage.StorageArea, enabled: () => { throw new Error("broken"); } });
    expect(() => log.count(track("dummyVid001"))).not.toThrow();
    await expect(log.count(track("dummyVid001"))).resolves.toBeUndefined();
  });

  it("ignores counts while all data is erased and restarts recording afterwards when the setting is on", async () => {
    const { storage, log, setNow } = setup({ now: december });
    const queued = log.count(track("dummyVid001"));
    await log.suspend();
    await log.count(track("dummyVid002"));
    await queued;
    expect(storage.data).toEqual({});
    setNow(december + 5_000);
    await log.resume();
    expect(storage.data).toEqual({ [LISTENING_LOG_META_KEY]: { version: 1, startedAt: december + 5_000, months: [] } });
    await log.count(track("dummyVid003"));
    expect(storage.data[LISTENING_LOG_META_KEY]).toMatchObject({ startedAt: december + 5_000, months: ["2026-12"] });

    const off = setup({ now: december });
    off.setEnabled(false);
    await off.log.suspend();
    await off.log.resume();
    expect(off.storage.data).toEqual({});
  });

  it("drops queued counts after a reset of all extension data", async () => {
    const { storage, log } = setup({ now: december });
    const pending = log.count(track("dummyVid001"));
    log.reset();
    await pending;
    expect(storage.data).toEqual({});
  });
});
