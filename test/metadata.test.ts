import { describe, expect, it, vi } from "vitest";
import type { Track } from "../src/core/types";
import { toWireTrack } from "../src/core/protocol";
import { portableTrack } from "../src/shared/vault-library";
import { createMetadataDeps, createRateQueue, enrichKeyless, lookupArtistTags, lookupItunes, META_CACHE_TTL, metadataCacheKey, MetadataError, parseVideoTitle, pruneMetaCache } from "../src/shared/metadata";
import type { MetaCache } from "../src/shared/metadata";
import { extractYouTubeVideoId, resolveYouTubeId } from "../src/shared/youtube-search";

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
  it("upgrades allowed iTunes artwork to 600 pixels and rejects other hosts", async () => {
    expect(await lookupItunes("Artist", "Song", jsonFetch({ results: [{ ...song, artworkUrl100: "https://is1-ssl.mzstatic.com/image/100x100bb.jpg" }] })))
      .toMatchObject({ artwork: "https://is1-ssl.mzstatic.com/image/600x600bb.jpg" });
    expect((await lookupItunes("Artist", "Song", jsonFetch({ results: [{ ...song, artworkUrl100: "https://example.com/100x100bb.jpg" }] })))?.artwork).toBeUndefined();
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

describe("YouTube search results", () => {
  const validId = "dummyVid001";
  const html = (data: unknown) => `<script>var ytInitialData = ${JSON.stringify(data)};</script>`;
  it("skips ads, shorts, live streams and invalid IDs", () => {
    expect(extractYouTubeVideoId(html({ contents: [
      { adSlotRenderer: { videoRenderer: { videoId: "aaaaaaaaaaa" } } },
      { reelShelfRenderer: { videoRenderer: { videoId: "bbbbbbbbbbb" } } },
      { videoRenderer: { videoId: "ccccccccccc", badges: [{ metadataBadgeRenderer: { style: "BADGE_STYLE_TYPE_LIVE_NOW" } }] } },
      { videoRenderer: { videoId: "short" } },
      { videoRenderer: { videoId: validId, title: { simpleText: 'A } " title' } } },
    ] }))).toBe(validId);
  });
  it("accepts window assignment and rejects malformed/missing data", () => {
    expect(extractYouTubeVideoId(`<script>window["ytInitialData"] = {"videoRenderer":{"videoId":"${validId}"}};</script>`)).toBe(validId);
    expect(extractYouTubeVideoId('<script>var ytInitialData = {broken};</script>')).toBeUndefined();
    expect(extractYouTubeVideoId(`<a videoId="${validId}"></a>`)).toBeUndefined();
  });
  it("fetches search HTML and returns its first eligible video", async () => {
    expect(await resolveYouTubeId("Artist", "Song", vi.fn(async () => new Response(html({ videoRenderer: { videoId: validId } }))))).toBe(validId);
  });
});
