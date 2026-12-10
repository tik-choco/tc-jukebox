import { describe, expect, it, vi } from "vitest";
import type { Track } from "../src/core/types";
import { toWireTrack } from "../src/core/protocol";
import { portableTrack } from "../src/shared/vault-library";
import { buildTrackCredits, cleanCreditName, createMetadataDeps, createRateQueue, enrichKeyless, fetchTrackCredits, lookupArtistTags, lookupItunes, lookupRecordingCredits, META_CACHE_TTL, metadataCacheKey, MetadataError, parseVideoTitle, pruneMetaCache, readCachedCredits, searchRecordingForCredits } from "../src/shared/metadata";
import type { CreditRole, MetaCache } from "../src/shared/metadata";

function jsonFetch(data: unknown): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }));
}

describe("video titles", () => {
  it.each([
    ["Artist - Song (Official Music Video)", "Channel", "Artist", "Song"],
    ["米津玄師『Lemon』", "Channel", "米津玄師", "Lemon"],
    ["宇多田ヒカル「光」 [MV]", "Channel", "宇多田ヒカル", "光"],
    ["Song Official Audio", "Artist - Topic", "Artist", "Song"],
    ["Song (Lyric Video)", "ArtistVEVO", "Artist", "Song"],
    ["Song [4K]", "Artist Official", "Artist", "Song"],
    ["「夜に駆ける」", "YOASOBI 公式", "YOASOBI", "夜に駆ける"],
    ["Artist / Song [Official Video]", "Channel", "Artist", "Song"],
    ["Song 歌ってみた", "Singer", "Singer", "Song 歌ってみた"],
    ["Artist『Song』 歌ってみた", "Singer", "Artist", "Song 歌ってみた"],
    ["Song [MV 歌ってみた]", "Singer", "Singer", "Song [MV 歌ってみた]"],
  ])("parses %s", (input, channel, artist, title) => {
    expect(parseVideoTitle(input, channel)).toEqual({ artist, title });
  });
});

describe("public metadata", () => {
  const song = { trackName: "Song", artistName: "Artist", primaryGenreName: "J-Pop", trackTimeMillis: 123456 };
  it("prefers normalized title and partial artist matches", async () => {
    const fetchImpl = jsonFetch({ results: [{ ...song, artistName: "Other" }, { ...song, trackName: "ＳＯＮＧ", artistName: "Artist & Friend" }] });
    expect(await lookupItunes("Artist", "Song", fetchImpl)).toMatchObject({ artist: "Artist & Friend", trusted: true, durationSec: 123 });
    expect(String(vi.mocked(fetchImpl).mock.calls[0][0])).toContain("country=JP");
  });
  it("declines unrelated titles and does not trust artist mismatches", async () => {
    expect(await lookupItunes("Artist", "Song", jsonFetch({ results: [{ ...song, trackName: "Completely different" }] }))).toBeUndefined();
    expect(await lookupItunes("Somebody else", "Song", jsonFetch({ results: [song] }))).toMatchObject({ trusted: false });
  });
  it("omits artwork from an iTunes Search match", async () => {
    expect(await lookupItunes("Artist", "Song", jsonFetch({ results: [{ ...song, artworkUrl100: "https://is1-ssl.mzstatic.com/image/100x100bb.jpg" }] })))
      .toEqual({ title: "Song", artist: "Artist", durationSec: 123, genre: "J-Pop", trusted: true });
  });
  it("sorts artist tags by count, limits to six, and normalizes", async () => {
    const tags = ["Pop", "JPOP", "Rock", "Dance", "Electronic", "Jazz", "Excluded"].map((name, i) => ({ name, count: 6 - i }));
    expect(await lookupArtistTags("Artist", jsonFetch({ artists: [{ tags: [...tags].reverse() }] }))).toEqual(["pop", "j-pop", "rock", "dance", "electronic", "jazz"]);
    expect(await lookupArtistTags("Artist", jsonFetch({ artists: [] }))).toEqual([]);
  });
  it("propagates transient failures as typed errors", async () => {
    await expect(lookupArtistTags("Artist", vi.fn(async () => new Response("", { status: 503 })))).rejects.toMatchObject({ name: "MetadataError", status: 503 });
    await expect(lookupItunes("Artist", "Song", vi.fn(async () => { throw new Error("offline"); }))).rejects.toBeInstanceOf(MetadataError);
  });
  it("merges canonical trusted data and tags without changing the input", async () => {
    const track: Track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", ...parseVideoTitle("Artist - Song [MV]", "Channel"), tags: ["existing"], artwork: "https://i.ytimg.com/old.jpg" };
    const fetchImpl = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(String(url).includes("itunes.apple.com")
      ? { results: [song] } : { artists: [{ tags: [{ name: "Rock", count: 2 }] }] })));
    const result = await enrichKeyless(track, createMetadataDeps({ fetchImpl }));
    expect(result).toMatchObject({ title: "Song", artist: "Artist", durationSec: 123, tags: ["existing", "j-pop", "rock"], artwork: track.artwork });
    expect(track.title).toBe("Song");
  });
  it("only enriches tags when no title matches", async () => {
    const track: Track = { id: "ext:test", title: "Song", artist: "Artist", tags: [] };
    const fetchImpl = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(String(url).includes("itunes.apple.com")
      ? { results: [{ ...song, trackName: "Unrelated" }] } : { artists: [{ tags: [{ name: "Rock", count: 1 }] }] })));
    expect(await enrichKeyless(track, createMetadataDeps({ fetchImpl }))).toEqual({ ...track, tags: ["rock"] });
  });
  it("uses trusted album metadata for local playback without adding it to peer or vault payloads", async () => {
    const track: Track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "Song", artist: "Artist", tags: [] };
    const fetchImpl = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(String(url).includes("itunes.apple.com")
      ? { results: [{ ...song, collectionName: "  Demo album  " }] } : { artists: [] })));
    const result = await enrichKeyless(track, createMetadataDeps({ fetchImpl }));
    expect(result.album).toBe("Demo album");
    expect(toWireTrack(result)).not.toHaveProperty("album");
    expect(portableTrack(result)).not.toHaveProperty("album");
  });
  it("preserves canonical Spotify titles after YouTube resolution", async () => {
    const track: Track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", spotifyId: "0123456789012345678901", title: "Song - Part Two", artist: "Artist", artwork: "https://i.ytimg.com/old.jpg", tags: [] };
    const fetchImpl = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(String(url).includes("itunes.apple.com") ? { results: [] } : { artists: [] })));
    expect(await enrichKeyless(track, createMetadataDeps({ fetchImpl }))).toEqual(track);
    expect(new URL(String(fetchImpl.mock.calls[0][0])).searchParams.get("term")).toBe("Artist Song - Part Two");
  });
  it("keeps a parsed YouTube song title intact across enrichment and retries", async () => {
    const track: Track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", ...parseVideoTitle("Artist - Song - Part Two", "Channel"), artwork: "https://i.ytimg.com/old.jpg", tags: [] };
    let busy = true;
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("itunes.apple.com")) return new Response(JSON.stringify({ results: [] }));
      return busy ? new Response("", { status: 503 }) : new Response(JSON.stringify({ artists: [] }));
    });
    let partial: Track | undefined;
    try {
      await enrichKeyless(track, createMetadataDeps({ fetchImpl }));
    } catch (error) {
      partial = (error as MetadataError).partial;
    }
    expect(partial).toEqual(track);
    busy = false;
    expect(await enrichKeyless(partial!, createMetadataDeps({ fetchImpl }))).toEqual(track);
    const urls = fetchImpl.mock.calls.map(([url]) => new URL(String(url)));
    expect(urls.filter((url) => url.hostname === "itunes.apple.com").map((url) => url.searchParams.get("term")))
      .toEqual(["Artist Song - Part Two", "Artist Song - Part Two"]);
    expect(urls.filter((url) => url.hostname === "musicbrainz.org").map((url) => url.searchParams.get("query")))
      .toEqual(['artist:"Artist"', 'artist:"Artist"']);
  });
});

describe("metadata scheduling and persistent cache", () => {
  it.each([3500, 1200])("spaces concurrent requests by %i milliseconds and recovers after rejection", async (interval) => {
    let time = 100;
    const starts: number[] = [];
    const queue = createRateQueue(interval, () => time, async (delay) => { time += delay; });
    const first = queue(async () => { starts.push(time); throw new Error("retry"); });
    const second = queue(async () => { starts.push(time); return "ok"; });
    const third = queue(async () => { starts.push(time); return "ok"; });
    await expect(first).rejects.toThrow("retry");
    expect(await Promise.all([second, third])).toEqual(["ok", "ok"]);
    expect(starts).toEqual([100, 100 + interval, 100 + interval * 2]);
  });
  it("expires at 30 days and retains the 500 most recently accessed entries", () => {
    const time = META_CACHE_TTL + 1000;
    const cache: MetaCache = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`entry${i}`, { checkedAt: time - 1, accessedAt: i, tags: [] }]));
    cache.expired = { checkedAt: time - META_CACHE_TTL, accessedAt: time, tags: [] };
    const kept = pruneMetaCache(cache, time);
    expect(Object.keys(kept)).toHaveLength(500);
    expect(kept.expired).toBeUndefined();
    expect(kept.entry0).toBeUndefined();
    expect(kept.entry500).toBeDefined();
  });
  it("uses normalized keys and reuses successful results after worker restart", async () => {
    let stored: Record<string, unknown> = {};
    const storage = { get: async () => stored, set: async (items: Record<string, unknown>) => { stored = { ...stored, ...items }; } };
    const fetchImpl = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(String(url).includes("itunes.apple.com") ? { results: [] } : { artists: [] })));
    const track: Track = { id: "ext:test", title: "Song", artist: "Artist", tags: [] };
    await enrichKeyless(track, createMetadataDeps({ fetchImpl, storage }));
    await enrichKeyless(track, createMetadataDeps({ fetchImpl, storage }));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(metadataCacheKey(" ＡＲＴＩＳＴ ", " SONG ")).toBe("ta:artist|song");
    expect(Object.keys(stored.metaCache as object)).toEqual(["ta:artist|song"]);
  });
  it("does not cache a failed lookup", async () => {
    const storage = { get: async () => ({}), set: vi.fn(async () => undefined) };
    await expect(enrichKeyless({ id: "ext:a", title: "Song", artist: "Artist", tags: [] }, createMetadataDeps({ storage, fetchImpl: vi.fn(async () => new Response("", { status: 503 })) }))).rejects.toBeInstanceOf(MetadataError);
    expect(storage.set).toHaveBeenCalledWith({ metaCache: {} });
  });
  it("applies iTunes partial data and reuses it after canonical artist changes", async () => {
    let stored: Record<string, unknown> = {};
    const storage = { get: async () => stored, set: async (items: Record<string, unknown>) => { stored = { ...stored, ...items }; } };
    let busy = true;
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("itunes.apple.com")) return new Response(JSON.stringify({ results: [{ trackName: "Song", artistName: "Artist & Friend", primaryGenreName: "Pop" }] }));
      return busy ? new Response("", { status: 503 }) : new Response(JSON.stringify({ artists: [{ tags: [{ name: "Rock", count: 1 }] }] }));
    });
    const track: Track = { id: "ext:test", title: "Song", artist: "Artist", tags: [] };
    let partial: Track | undefined;
    try { await enrichKeyless(track, createMetadataDeps({ fetchImpl, storage })); } catch (error) {
      expect(error).toMatchObject({ provider: "MusicBrainz", status: 503 });
      partial = (error as MetadataError).partial;
    }
    expect(partial).toMatchObject({ artist: "Artist & Friend", title: "Song", tags: ["pop"] });
    expect((stored.metaCache as MetaCache)["ta:artist|song"]).toMatchObject({ itunesComplete: true, musicBrainzComplete: false });
    busy = false;
    expect(await enrichKeyless(partial!, createMetadataDeps({ fetchImpl, storage }))).toMatchObject({ artist: "Artist & Friend", tags: ["pop", "rock"] });
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).includes("itunes.apple.com"))).toHaveLength(1);
    expect(Object.keys(stored.metaCache as MetaCache)).toEqual(["ta:artist|song"]);
  });
  it("still tries MusicBrainz when iTunes fails, then retries only iTunes", async () => {
    let stored: Record<string, unknown> = {};
    const storage = { get: async () => stored, set: async (items: Record<string, unknown>) => { stored = { ...stored, ...items }; } };
    let offline = true;
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("itunes.apple.com")) return offline ? new Response("", { status: 503 }) : new Response(JSON.stringify({ results: [] }));
      return new Response(JSON.stringify({ artists: [{ tags: [{ name: "Jazz", count: 2 }] }] }));
    });
    const track: Track = { id: "ext:test", title: "Song", artist: "Artist", tags: [] };
    await expect(enrichKeyless(track, createMetadataDeps({ fetchImpl, storage }))).rejects.toMatchObject({ provider: "iTunes", partial: { tags: ["jazz"] } });
    offline = false;
    expect(await enrichKeyless(track, createMetadataDeps({ fetchImpl, storage }))).toMatchObject({ tags: ["jazz"] });
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).includes("musicbrainz.org"))).toHaveLength(1);
  });
});

describe("track credits", () => {
  const mbid = "00000000-0000-4000-8000-000000000001";
  const other = "00000000-0000-4000-8000-000000000002";
  const recording = (overrides: Record<string, unknown> = {}) => ({
    id: mbid, score: 100, title: "Song", length: 200000, "artist-credit": [{ name: "Artist", artist: { name: "Artist" } }], ...overrides,
  });
  const artistRel = (type: string, name: string, extra: Record<string, unknown> = {}) => ({ type, "target-type": "artist", artist: { id: other, name }, ...extra });
  const details = {
    relations: [
      artistRel("producer", "Producer A"),
      artistRel("arranger", "Arranger A"),
      artistRel("vocal", "Singer"),
      artistRel("engineer", "Engineer"),
      artistRel("mix", "Mixer"),
      { type: "performance", "target-type": "work", work: { id: other, relations: [
        artistRel("lyricist", "Lyricist A"), artistRel("composer", "Composer A", { "target-credit": "Composer Credited" }),
        artistRel("writer", "Writer A"), artistRel("arranger", "Arranger A"), artistRel("publisher", "Publisher"),
      ] } },
    ],
  };
  const searchUrl = (fetchImpl: typeof fetch) => new URL(String(vi.mocked(fetchImpl).mock.calls[0][0]));

  it("searches once with escaped Lucene values and never sends the duration", async () => {
    const fetchImpl = jsonFetch({ recordings: [recording({ title: 'So"ng\\' })] });
    expect(await searchRecordingForCredits('So"ng\\', "Artist", 200, fetchImpl)).toBe(mbid);
    const url = searchUrl(fetchImpl);
    expect(url.origin + url.pathname).toBe("https://musicbrainz.org/ws/2/recording");
    expect(url.searchParams.get("query")).toBe('recording:"So\\"ng\\\\" AND artist:"Artist"');
    expect(url.searchParams.get("limit")).toBe("5");
    expect(url.searchParams.get("fmt")).toBe("json");
    expect(url.search).not.toContain("200");
    expect(vi.mocked(fetchImpl)).toHaveBeenCalledTimes(1);
  });
  it("requires a score of 90, a normalized title match and an artist credit match", async () => {
    expect(await searchRecordingForCredits("Song", "Artist", undefined, jsonFetch({ recordings: [recording({ score: 89 })] }))).toBeUndefined();
    expect(await searchRecordingForCredits("Song", "Artist", undefined, jsonFetch({ recordings: [recording({ score: 90 })] }))).toBe(mbid);
    expect(await searchRecordingForCredits("Song", "Artist", undefined, jsonFetch({ recordings: [recording({ title: "Song (Remix)" })] }))).toBeUndefined();
    expect(await searchRecordingForCredits("Song", "Artist", undefined, jsonFetch({ recordings: [recording({ "artist-credit": [{ name: "Other" }] })] }))).toBeUndefined();
    expect(await searchRecordingForCredits(" ＳＯＮＧ ", "artist", undefined, jsonFetch({ recordings: [recording({ "artist-credit": [{ name: "Alias", artist: { name: "ARTIST" } }] })] }))).toBe(mbid);
    expect(await searchRecordingForCredits("Song", "Artist", undefined, jsonFetch({ recordings: [recording({ id: "not-a-uuid" })] }))).toBeUndefined();
  });
  it("rejects a length difference over 7 seconds and accepts missing lengths", async () => {
    expect(await searchRecordingForCredits("Song", "Artist", 207, jsonFetch({ recordings: [recording()] }))).toBe(mbid);
    expect(await searchRecordingForCredits("Song", "Artist", 208, jsonFetch({ recordings: [recording()] }))).toBeUndefined();
    expect(await searchRecordingForCredits("Song", "Artist", undefined, jsonFetch({ recordings: [recording()] }))).toBe(mbid);
    expect(await searchRecordingForCredits("Song", "Artist", 500, jsonFetch({ recordings: [recording({ length: undefined })] }))).toBe(mbid);
  });
  it("prefers the smallest length difference, then the higher score", async () => {
    const ids = ["00000000-0000-4000-8000-00000000000a", "00000000-0000-4000-8000-00000000000b", "00000000-0000-4000-8000-00000000000c"];
    const byLength = [recording({ id: ids[0], score: 100, length: 205000 }), recording({ id: ids[1], score: 91, length: 201000 }), recording({ id: ids[2], score: 100, length: undefined })];
    expect(await searchRecordingForCredits("Song", "Artist", 200, jsonFetch({ recordings: byLength }))).toBe(ids[1]);
    const byScore = [recording({ id: ids[0], score: 92, length: 201000 }), recording({ id: ids[1], score: 98, length: 199000 })];
    expect(await searchRecordingForCredits("Song", "Artist", 200, jsonFetch({ recordings: byScore }))).toBe(ids[1]);
  });
  it("validates the recording id before building the lookup URL", async () => {
    const fetchImpl = jsonFetch(details);
    await expect(lookupRecordingCredits("../artist?query=x", fetchImpl)).rejects.toBeInstanceOf(MetadataError);
    expect(fetchImpl).not.toHaveBeenCalled();
    await lookupRecordingCredits(mbid, fetchImpl);
    const url = new URL(String(vi.mocked(fetchImpl).mock.calls[0][0]));
    expect(url.pathname).toBe(`/ws/2/recording/${mbid}`);
    expect(url.searchParams.get("inc")).toBe("artist-rels work-rels work-level-rels");
  });
  it("classifies writer, arranger and producer relations and drops performers and engineers", async () => {
    expect(await lookupRecordingCredits(mbid, jsonFetch(details))).toEqual([
      { role: "lyricist", names: ["Lyricist A"] },
      { role: "composer", names: ["Composer Credited"] },
      { role: "writer", names: ["Writer A"] },
      { role: "arranger", names: ["Arranger A"] },
      { role: "producer", names: ["Producer A"] },
    ]);
    await expect(lookupRecordingCredits(mbid, jsonFetch({}))).rejects.toBeInstanceOf(MetadataError);
  });
  it("cleans names and applies per-role and total limits", () => {
    expect(cleanCreditName("  A\u0000\u0007  B\n ")).toBe("A B");
    expect(cleanCreditName("A\u200B\u200EB\u2028C\uFEFF")).toBe("AB C");
    expect(cleanCreditName("x".repeat(100))).toHaveLength(80);
    const many = (role: CreditRole, prefix: string) => Array.from({ length: 10 }, (_, i) => [role, `${prefix}${i}`] as const);
    const credits = buildTrackCredits([
      ["composer", "Dup"], ["composer", " dup "], ["composer", ""], ["composer", "\u0001"],
      ...many("lyricist", "L"), ...many("writer", "W"), ...many("arranger", "A"), ...many("producer", "P"),
    ]);
    expect(credits.map((item) => item.role)).toEqual(["lyricist", "composer", "writer", "arranger"]);
    expect(credits[0].names).toHaveLength(8);
    expect(credits[1].names).toEqual(["Dup"]);
    expect(credits.reduce((sum, item) => sum + item.names.length, 0)).toBe(24);
    expect(credits[3].names).toHaveLength(7);
  });

  function memoryStorage(initial: Record<string, unknown> = {}) {
    let stored = initial;
    return { storage: { get: async () => stored, set: vi.fn(async (items: Record<string, unknown>) => { stored = { ...stored, ...items }; }) }, read: () => stored };
  }
  const track: Track = { id: "ext:test", title: "Song", artist: "Artist", durationSec: 200, tags: [] };

  it("caches an empty result searched with the canonical match and reuses it", async () => {
    const match = { title: "Song", artist: "Artist", trusted: true };
    const { storage, read } = memoryStorage({ metaCache: { "ta:artist|song": { checkedAt: 5, accessedAt: 5, match, tags: [], itunesComplete: true, musicBrainzComplete: true } } });
    const fetchImpl = jsonFetch({ recordings: [] });
    expect(await fetchTrackCredits(track, createMetadataDeps({ fetchImpl, storage, now: () => 10 }))).toEqual([]);
    expect(await fetchTrackCredits(track, createMetadataDeps({ fetchImpl, storage, now: () => 10 }))).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const entry = (read().metaCache as MetaCache)["ta:artist|song"];
    expect(entry).toMatchObject({ credits: [], creditsComplete: true, itunesComplete: true, musicBrainzComplete: true });
    expect(entry).not.toHaveProperty("mbid");
  });
  it("reads only finalized credits from the cache without a network request", async () => {
    const credits = [{ role: "composer", names: ["Writer"] }];
    const { storage } = memoryStorage({ metaCache: {
      "ta:artist|song": { checkedAt: 5, accessedAt: 5, tags: [], credits, creditsComplete: true },
      "ta:other|song": { checkedAt: 5, accessedAt: 5, tags: [], credits },
    } });
    const fetchImpl = vi.fn();
    const deps = createMetadataDeps({ fetchImpl, storage, now: () => 10 });
    expect(await readCachedCredits(track, deps)).toEqual(credits);
    expect(await readCachedCredits({ ...track, artist: "Other" }, deps)).toBeUndefined();
    expect(await readCachedCredits({ ...track, artist: "Missing" }, deps)).toBeUndefined();
    expect(await readCachedCredits({ ...track, localAudioId: "local" }, deps)).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("does not finalize an empty result searched with library values", async () => {
    const { storage, read } = memoryStorage();
    const fetchImpl = jsonFetch({ recordings: [] });
    expect(await fetchTrackCredits(track, createMetadataDeps({ fetchImpl, storage }))).toEqual([]);
    expect(await fetchTrackCredits(track, createMetadataDeps({ fetchImpl, storage }))).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(read().metaCache).toEqual({});
  });
  it("stores found credits without a match as a new entry that is not mistaken for a legacy one", async () => {
    const { storage, read } = memoryStorage();
    const fetchImpl = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(new URL(String(url)).pathname === "/ws/2/recording"
      ? { recordings: [recording()] } : details)));
    expect(await fetchTrackCredits(track, createMetadataDeps({ fetchImpl, storage }))).toHaveLength(5);
    expect((read().metaCache as MetaCache)["ta:artist|song"]).toMatchObject({ creditsComplete: true, itunesComplete: false, musicBrainzComplete: false });
  });
  it("keeps credits saved during tag enrichment when the canonical match is unchanged", async () => {
    const credits = [{ role: "composer" as const, names: ["A"] }];
    const { storage, read } = memoryStorage({ metaCache: { "ta:artist|song": { checkedAt: 5, accessedAt: 5, tags: [], itunesComplete: false, musicBrainzComplete: false } } });
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("itunes.apple.com")) {
        // Simulates fetchTrackCredits saving while the iTunes lookup is in flight.
        const cache = read().metaCache as MetaCache;
        await storage.set({ metaCache: { ...cache, "ta:artist|song": { ...cache["ta:artist|song"], credits, creditsComplete: true } } });
        return new Response(JSON.stringify({ results: [] }));
      }
      return new Response(JSON.stringify({ artists: [] }));
    });
    await enrichKeyless(track, createMetadataDeps({ fetchImpl, storage, now: () => 10 }));
    expect((read().metaCache as MetaCache)["ta:artist|song"]).toMatchObject({ itunesComplete: true, musicBrainzComplete: true, credits, creditsComplete: true });
  });
  it("clears credits when tag enrichment finds a new canonical match", async () => {
    const credits = [{ role: "composer" as const, names: ["A"] }];
    const { storage, read } = memoryStorage({ metaCache: { "ta:artist|song": { checkedAt: 5, accessedAt: 5, tags: [], itunesComplete: false, musicBrainzComplete: true, credits, creditsComplete: true } } });
    const fetchImpl = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(String(url).includes("itunes.apple.com")
      ? { results: [{ trackName: "Song", artistName: "Artist", trackTimeMillis: 200000 }] } : { artists: [] })));
    await enrichKeyless(track, createMetadataDeps({ fetchImpl, storage, now: () => 10 }));
    const entry = (read().metaCache as MetaCache)["ta:artist|song"];
    expect(entry.match).toMatchObject({ trusted: true });
    expect(entry).not.toHaveProperty("credits");
    expect(entry).not.toHaveProperty("creditsComplete");
  });
  it("uses the cached iTunes match, keeps existing fields and shares the MusicBrainz queue", async () => {
    const match = { title: "Canonical Song", artist: "Canonical Artist", durationSec: 201, trusted: true };
    const { storage, read } = memoryStorage({ metaCache: { "ta:artist|song": { checkedAt: 5, accessedAt: 5, match, tags: ["rock"], itunesComplete: true, musicBrainzComplete: true } } });
    let time = 10;
    const starts: number[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      starts.push(time);
      return new Response(JSON.stringify(new URL(String(url)).pathname === "/ws/2/recording"
        ? { recordings: [recording({ title: "Canonical Song", "artist-credit": [{ name: "Canonical Artist" }] })] } : details));
    });
    const deps = createMetadataDeps({ fetchImpl, storage, now: () => time, sleep: async (delay) => { time += delay; } });
    await deps.musicBrainzQueue(async () => { starts.push(time); });
    const credits = await fetchTrackCredits(track, deps);
    expect(credits).toHaveLength(5);
    expect(starts).toEqual([10, 1210, 2410]);
    const query = new URL(String(fetchImpl.mock.calls[0][0])).searchParams.get("query");
    expect(query).toBe('recording:"Canonical Song" AND artist:"Canonical Artist"');
    expect((read().metaCache as MetaCache)["ta:artist|song"]).toMatchObject({ checkedAt: 5, match, tags: ["rock"], itunesComplete: true, musicBrainzComplete: true, creditsComplete: true, credits });
  });
  it("does not store failures and does not retry them", async () => {
    const { storage, read } = memoryStorage();
    const busy = vi.fn(async () => new Response("", { status: 503 }));
    await expect(fetchTrackCredits(track, createMetadataDeps({ fetchImpl: busy, storage }))).rejects.toMatchObject({ name: "MetadataError", status: 503 });
    expect(busy).toHaveBeenCalledTimes(1);
    const lookupFails = vi.fn(async (url: string | URL | Request) => new URL(String(url)).pathname === "/ws/2/recording"
      ? new Response(JSON.stringify({ recordings: [recording()] })) : new Response("not json"));
    await expect(fetchTrackCredits(track, createMetadataDeps({ fetchImpl: lookupFails, storage }))).rejects.toBeInstanceOf(MetadataError);
    expect(lookupFails).toHaveBeenCalledTimes(2);
    expect(read().metaCache).toEqual({});
  });
  it("treats legacy and malformed entries as not fetched without changing completion of other lookups", async () => {
    const legacy = { checkedAt: 5, accessedAt: 5, tags: ["rock"] };
    const { storage, read } = memoryStorage({ metaCache: { "ta:artist|song": legacy, "ta:artist|broken": { ...legacy, creditsComplete: true, credits: [{ role: "singer", names: ["X"] }] } } });
    const fetchImpl = jsonFetch({ recordings: [] });
    const deps = createMetadataDeps({ fetchImpl, storage, now: () => 10 });
    expect(await fetchTrackCredits(track, deps)).toEqual([]);
    expect(await fetchTrackCredits({ ...track, title: "Broken" }, deps)).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const entry = (read().metaCache as MetaCache)["ta:artist|song"];
    expect(entry.itunesComplete).toBeUndefined();
    expect(entry.musicBrainzComplete).toBeUndefined();
    // The legacy entry still counts as complete for tag enrichment.
    const enrichFetch = jsonFetch({});
    expect(await enrichKeyless(track, createMetadataDeps({ fetchImpl: enrichFetch, storage, now: () => 10 }))).toMatchObject({ tags: ["rock"] });
    expect(enrichFetch).not.toHaveBeenCalled();
  });
  it("returns sanitized stored credits and skips local AI songs", async () => {
    const { storage } = memoryStorage({ metaCache: { "ta:artist|song": { checkedAt: 5, accessedAt: 5, tags: [], creditsComplete: true, credits: [{ role: "composer", names: [" A ", "A"] }] } } });
    const fetchImpl = jsonFetch({ recordings: [] });
    expect(await fetchTrackCredits(track, createMetadataDeps({ fetchImpl, storage, now: () => 10 }))).toEqual([{ role: "composer", names: ["A"] }]);
    expect(await fetchTrackCredits({ ...track, localAudioId: "local-1" }, createMetadataDeps({ fetchImpl, storage }))).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
