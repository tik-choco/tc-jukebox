import { describe, expect, it } from "vitest";
import {
  createLyricsTranslationCache, LYRICS_TRANSLATION_CACHE_KEY, LYRICS_TRANSLATION_CACHE_MAX_ENTRIES,
  LYRICS_TRANSLATION_CACHE_TTL, lyricsTranslationCacheKey, pruneLyricsTranslationCache,
} from "../src/shared/lyrics-translation-cache";
import type { LyricsTranslationStorage } from "../src/shared/lyrics-translation-cache";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const key = (index: number, suffix = "en:none") => `${index.toString(16).padStart(64, "0")}:${suffix}`;

function memoryStorage(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = structuredClone(initial);
  const storage: LyricsTranslationStorage = {
    async get(name) { return name in data ? { [name]: structuredClone(data[name]) } : {}; },
    async set(items) { Object.assign(data, structuredClone(items)); },
    async remove(names) { for (const name of [names].flat()) delete data[name]; },
  };
  return { storage, data };
}

describe("lyricsTranslationCacheKey", () => {
  it("hashes the sent lines and adds the language and reading", async () => {
    const value = await lyricsTranslationCacheKey(["a", "b"], "ja", "hiragana");
    expect(value).toMatch(/^[0-9a-f]{64}:ja:hiragana$/);
    expect(value).not.toContain("a\nb");
    expect(await lyricsTranslationCacheKey(["a", "b"], "ja", "hiragana")).toBe(value);
    expect(await lyricsTranslationCacheKey(["a", "b"], "en", "hiragana")).not.toBe(value);
    expect(await lyricsTranslationCacheKey(["a", "b"], "ja", undefined)).toMatch(/:ja:none$/);
    expect((await lyricsTranslationCacheKey(["ab"], "ja", "hiragana")).slice(0, 64)).not.toBe(value.slice(0, 64));
  });
});

describe("pruneLyricsTranslationCache", () => {
  const now = 100 * DAY;
  const entry = (at: number, accessedAt = at) => ({ at, accessedAt, lines: [{ i: 0, t: "Hello" }] });

  it("drops broken, expired and future entries and unknown keys", () => {
    const raw = {
      [key(1)]: entry(now - DAY),
      [key(2)]: entry(now - LYRICS_TRANSLATION_CACHE_TTL),
      [key(3)]: entry(now + 1),
      [key(4)]: { at: now, accessedAt: now, lines: [] },
      [key(5)]: { at: now, accessedAt: now, lines: [{ i: 0, t: 1 }] },
      [key(6)]: { at: now, accessedAt: now, lines: [{ i: 0 }] },
      [key(7)]: { at: now, accessedAt: now, lines: [{ i: 0, t: "a" }, { i: 0, t: "b" }] },
      [key(8)]: { at: now, accessedAt: now, lines: [{ i: 0, t: "a", text: "original" }] },
      [key(9)]: { at: now, accessedAt: now, lines: [{ i: 0, t: "x".repeat(301) }] },
      [key(10)]: { at: "now", accessedAt: now, lines: [{ i: 0, t: "a" }] },
      "not-a-key": entry(now),
      [key(11, "fr:none")]: entry(now),
    };
    expect(Object.keys(pruneLyricsTranslationCache(raw, now))).toEqual([key(1)]);
    expect(pruneLyricsTranslationCache("broken", now)).toEqual({});
    expect(pruneLyricsTranslationCache([entry(now)], now)).toEqual({});
  });

  it("keeps the most recently used entries up to the count limit", () => {
    const raw = Object.fromEntries(Array.from({ length: LYRICS_TRANSLATION_CACHE_MAX_ENTRIES + 10 },
      (_, index) => [key(index), entry(now - DAY, now - DAY + index)]));
    const kept = Object.keys(pruneLyricsTranslationCache(raw, now));
    expect(kept).toHaveLength(LYRICS_TRANSLATION_CACHE_MAX_ENTRIES);
    expect(kept).not.toContain(key(0));
    expect(kept).toContain(key(LYRICS_TRANSLATION_CACHE_MAX_ENTRIES + 9));
  });

  it("stays within the size limit", () => {
    const big = (index: number) => ({ at: now, accessedAt: now - index,
      lines: Array.from({ length: 2_000 }, (_, i) => ({ i, t: "x".repeat(300) })) });
    const raw = Object.fromEntries(Array.from({ length: 5 }, (_, index) => [key(index), big(index)]));
    const kept = Object.keys(pruneLyricsTranslationCache(raw, now));
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(5);
    expect(kept[0]).toBe(key(0));
    expect(new TextEncoder().encode(JSON.stringify(pruneLyricsTranslationCache(raw, now))).length).toBeLessThanOrEqual(2 * 1024 * 1024);
  });
});

describe("createLyricsTranslationCache", () => {
  it("stores, reads and refreshes entries without the original lyrics", async () => {
    let time = 10 * DAY;
    const { storage, data } = memoryStorage();
    const cache = createLyricsTranslationCache({ storage, now: () => time });
    const name = await lyricsTranslationCacheKey(["Hello"], "ja", undefined);
    await cache.put(name, [{ i: 0, t: "Konnichiwa" }]);
    expect(JSON.stringify(data)).not.toContain("Hello");
    time += DAY;
    expect(await cache.get(name)).toEqual([{ i: 0, t: "Konnichiwa" }]);
    const stored = (data[LYRICS_TRANSLATION_CACHE_KEY] as Record<string, { at: number; accessedAt: number }>)[name];
    expect(stored).toMatchObject({ at: 10 * DAY, accessedAt: 11 * DAY });
    expect(await cache.get(key(99))).toBeUndefined();
  });

  it("expires entries after 30 days from when they were stored", async () => {
    let time = 10 * DAY;
    const { storage } = memoryStorage();
    const cache = createLyricsTranslationCache({ storage, now: () => time });
    await cache.put(key(1), [{ i: 0, t: "a" }]);
    time += 29 * DAY;
    expect(await cache.get(key(1))).toBeDefined();
    time += DAY;
    expect(await cache.get(key(1))).toBeUndefined();
  });

  it("evicts the least recently used entry when full", async () => {
    let time = 10 * DAY;
    const { storage, data } = memoryStorage();
    const cache = createLyricsTranslationCache({ storage, now: () => time });
    for (let index = 0; index < LYRICS_TRANSLATION_CACHE_MAX_ENTRIES; index++) {
      time++;
      await cache.put(key(index), [{ i: 0, t: "a" }]);
    }
    time += HOUR;
    await cache.get(key(0));
    time++;
    await cache.put(key(500), [{ i: 0, t: "a" }]);
    const kept = Object.keys(data[LYRICS_TRANSLATION_CACHE_KEY] as object);
    expect(kept).toHaveLength(LYRICS_TRANSLATION_CACHE_MAX_ENTRIES);
    expect(kept).toContain(key(0));
    expect(kept).toContain(key(500));
    expect(kept).not.toContain(key(1));
  });

  it("ignores invalid puts, prunes broken data and clears", async () => {
    const { storage, data } = memoryStorage({ [LYRICS_TRANSLATION_CACHE_KEY]: { [key(1)]: { at: 1, accessedAt: 1, lines: "bad" } } });
    const cache = createLyricsTranslationCache({ storage, now: () => DAY });
    await cache.put("bad-key", [{ i: 0, t: "a" }]);
    await cache.put(key(2), []);
    await cache.prune();
    expect(data[LYRICS_TRANSLATION_CACHE_KEY]).toEqual({});
    await cache.put(key(3), [{ i: 0, t: "a" }]);
    await cache.clear();
    expect(data).not.toHaveProperty(LYRICS_TRANSLATION_CACHE_KEY);
  });

  it("keeps working when storage is full", async () => {
    const { storage } = memoryStorage();
    storage.set = async () => { throw new Error("QUOTA_BYTES quota exceeded"); };
    const cache = createLyricsTranslationCache({ storage, now: () => DAY });
    await expect(cache.put(key(1), [{ i: 0, t: "a" }])).resolves.toBeUndefined();
  });

  it("rewrites the access time only when it is an hour old or more", async () => {
    let time = 10 * DAY;
    const { storage, data } = memoryStorage();
    const cache = createLyricsTranslationCache({ storage, now: () => time });
    await cache.put(key(1), [{ i: 0, t: "a" }]);
    const writes: unknown[] = [];
    const set = storage.set;
    storage.set = async items => { writes.push(items); await set(items); };
    time += HOUR - 1;
    expect(await cache.get(key(1))).toEqual([{ i: 0, t: "a" }]);
    expect(writes).toHaveLength(0);
    time += 1;
    expect(await cache.get(key(1))).toEqual([{ i: 0, t: "a" }]);
    expect(writes).toHaveLength(1);
    expect((data[LYRICS_TRANSLATION_CACHE_KEY] as Record<string, { accessedAt: number }>)[key(1)].accessedAt).toBe(time);
  });

  it("never writes back results after clear, even for calls already queued", async () => {
    let time = 10 * DAY;
    const { storage, data } = memoryStorage();
    const cache = createLyricsTranslationCache({ storage, now: () => time });
    await cache.put(key(1), [{ i: 0, t: "a" }]);
    time += DAY;
    const pending = [cache.put(key(2), [{ i: 0, t: "b" }]), cache.get(key(1)), cache.prune()];
    const cleared = cache.clear();
    await Promise.all([...pending, cleared]);
    expect(data).not.toHaveProperty(LYRICS_TRANSLATION_CACHE_KEY);
    await cache.put(key(3), [{ i: 0, t: "c" }]);
    expect(Object.keys(data[LYRICS_TRANSLATION_CACHE_KEY] as object)).toEqual([key(3)]);
  });

  it("drops a put whose clear happens while it is reading", async () => {
    const { storage, data } = memoryStorage();
    const cache = createLyricsTranslationCache({ storage, now: () => DAY });
    const get = storage.get;
    let clearing: Promise<void> | undefined;
    storage.get = async name => {
      const result = await get(name);
      clearing ??= cache.clear();
      return result;
    };
    await cache.put(key(1), [{ i: 0, t: "a" }]);
    await clearing;
    expect(data).not.toHaveProperty(LYRICS_TRANSLATION_CACHE_KEY);
  });

  it("merges into the latest stored copy right before writing", async () => {
    let time = 10 * DAY;
    const { storage, data } = memoryStorage();
    const cache = createLyricsTranslationCache({ storage, now: () => time });
    await cache.put(key(1), [{ i: 0, t: "a" }]);
    time += DAY;
    const get = storage.get;
    let reads = 0;
    storage.get = async name => {
      const result = await get(name);
      // Another writer adds an entry after the lookup but before the access-time refresh.
      if (++reads === 1) {
        data[LYRICS_TRANSLATION_CACHE_KEY] = { ...data[LYRICS_TRANSLATION_CACHE_KEY] as object,
          [key(2)]: { at: time, accessedAt: time, lines: [{ i: 0, t: "b" }] } };
      }
      return result;
    };
    await cache.get(key(1));
    expect(Object.keys(data[LYRICS_TRANSLATION_CACHE_KEY] as object).sort()).toEqual([key(1), key(2)]);
  });
});
