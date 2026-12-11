import { describe, expect, it } from "vitest";
import type { LibraryEntry } from "../src/core/types";
import { normalizeTag } from "../src/core/features";
import { TAG_CANONICAL_NAMES } from "../src/core/tag-vocabulary";
import { aiBatches, aiCacheKey, AI_RESPONSE_LIMIT, buildNameMessages, buildTaggingMessages, extractAiJson, InvalidAiResponseError, needsAiTagging, parseTaggingResponse, reserveAiRequest, resolveAiTags } from "../src/shared/ai-tagging";
import { LEGACY_GENRE_POSITIONS } from "./fixtures/legacy-genre-positions";

function entry(tags: string[] = [], fields: Partial<LibraryEntry> = {}): LibraryEntry {
  return { track: { id: "yt:dummyVid001", youtubeId: "dummyVid001", artist: "Dummy Artist", title: "Dummy Song", tags },
    liked: false, disliked: false, plays: 0, skips: 0, addedAt: 1, shared: false, ...fields };
}

describe("AI output parsing", () => {
  const json = '{"tracks":[{"i":0,"tags":["j-pop","upbeat"]}]}';
  it.each([json, `\`\`\`json\n${json}\n\`\`\``, `結果です。\n${json}\n以上です。`, `Example {}\n${json}`])("extracts complete JSON from surrounding text", content => {
    expect(parseTaggingResponse(content, 1)).toEqual([{ i: 0, tags: ["j-pop", "upbeat"] }]);
  });
  it("respects braces and escapes inside strings", () => {
    expect(parseTaggingResponse('{"tracks":[{"i":0,"tags":[],"artist":"Dummy {artist}","title":"Dummy \\\"song\\\""}]}', 1))
      .toEqual([{ i: 0, tags: [], artist: "Dummy {artist}", title: 'Dummy "song"' }]);
  });
  it.each(['{"tracks":[', '{"tracks":[{"i":0,"tags":[]}]} trailing {', '{"tracks":null}', '{"tracks":[]}', '{"tracks":[{"i":2,"tags":[]}]}'])
    ("rejects malformed JSON or schema where applicable", content => {
      if (content.includes("trailing")) expect(parseTaggingResponse(content, 1)).toEqual([{ i: 0, tags: [] }]);
      else expect(() => parseTaggingResponse(content, 1)).toThrow(InvalidAiResponseError);
    });
  it("rejects oversize output and duplicate or missing indices", () => {
    expect(() => extractAiJson("x".repeat(AI_RESPONSE_LIMIT + 1))).toThrow(InvalidAiResponseError);
    expect(() => parseTaggingResponse('{"tracks":[{"i":0,"tags":[]},{"i":0,"tags":[]}]}', 2)).toThrow(InvalidAiResponseError);
    expect(() => parseTaggingResponse(json, 2)).toThrow(InvalidAiResponseError);
  });
  it("normalizes aliases, discards untrusted tags, and keeps at most five", () => {
    const tags = [null, 5, "__proto__", "constructor", "unknown", "invented rock tag", "JPOP", "j-pop", "アニソン", "rock", "upbeat", "dance", "happy"];
    expect(parseTaggingResponse(JSON.stringify({ tracks: [{ i: 0, tags }] }), 1)).toEqual([{ i: 0, tags: ["rock", "j-pop", "anisong", "upbeat", "dance"] }]);
  });
  it("bounds optional title suggestions and requires artist and title together", () => {
    expect(parseTaggingResponse(JSON.stringify({ tracks: [{ i: 0, tags: [], artist: "x".repeat(121), title: "Song" }] }), 1)).toEqual([{ i: 0, tags: [] }]);
    expect(parseTaggingResponse(JSON.stringify({ tracks: [{ i: 0, tags: [], title: "Song" }] }), 1)).toEqual([{ i: 0, tags: [] }]);
  });
  it("accepts vocabulary aliases and partial matches as canonical names", () => {
    const tags = ["lofi", "lo-fi", "rnb", "r&b", "post-rock", "synth-pop", "invented rock tag"];
    expect(parseTaggingResponse(JSON.stringify({ tracks: [{ i: 0, tags }] }), 1)[0].tags)
      .toEqual(["lo-fi", "r&b", "post rock", "synthpop", "rock"]);
  });
  it("resolves compound responses and excludes inherited parents and Japanese substrings", () => {
    expect(resolveAiTags(["Hip-Hop/Rap", "r&b/soul", "singer/songwriter"]))
      .toEqual(["hip hop", "rap", "r&b", "soul", "singer-songwriter"]);
    expect(resolveAiTags(["deep house"])).toEqual(["deep house"]);
    expect(resolveAiTags(["ブロック", "日本語ロック日本語"])).toEqual([]);
  });
});

describe("AI work selection", () => {
  it("selects sparse or lexicon-free tags and excludes checked entries", () => {
    expect(needsAiTagging(entry())).toBe(true);
    expect(needsAiTagging(entry(["rock", "upbeat"]))).toBe(true);
    expect(needsAiTagging(entry(["unknown", "misc", "dummy"]))).toBe(true);
    expect(needsAiTagging(entry(["constructor", "__proto__", "dummy"]))).toBe(true);
    expect(needsAiTagging(entry(["rock", "upbeat", "happy"]))).toBe(false);
    expect(needsAiTagging(entry(["japanese city pop", "misc", "dummy"]))).toBe(false);
    expect(needsAiTagging(entry([], { aiCheckedAt: 0 }))).toBe(false);
  });
  it("splits selected tracks into batches of ten", () => {
    const entries = Array.from({ length: 23 }, () => entry());
    expect(aiBatches([...entries, entry([], { aiCheckedAt: 1 })]).map(batch => batch.length)).toEqual([10, 10, 3]);
    expect(aiBatches([])).toEqual([]);
  });
  it("retains every old lexicon exact and word-boundary match as known", () => {
    const legacyNames = Object.keys(LEGACY_GENRE_POSITIONS);
    expect(legacyNames).toHaveLength(94);
    // Frozen legacy boundary rule. Japanese aliases were exact-normalized before lookup.
    const legacyKnown = (tag: string) => {
      const normalized = normalizeTag(tag);
      return legacyNames.some(name => {
        let offset = normalized.indexOf(name);
        while (offset >= 0) {
          const before = normalized[offset - 1] ?? "";
          const after = normalized[offset + name.length] ?? "";
          if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
          offset = normalized.indexOf(name, offset + 1);
        }
        return false;
      });
    };
    for (const name of legacyNames) {
      for (const tag of [name, `dummy ${name} extra`, `dummy.${name}!extra`, `和文${name}和文`, `'${name}'`, `plain'${name}'end`, `x&${name}&y`]) {
        expect(legacyKnown(tag), tag).toBe(true);
        expect(needsAiTagging(entry([tag, "unknown-a", "unknown-b"])), tag).toBe(false);
        expect(resolveAiTags([tag]).length, tag).toBeGreaterThan(0);
      }
    }
  });
  it("uses the same known-tag resolution for work selection and responses", () => {
    for (const tag of ["lofi", "japanese city pop", "Hip-Hop/Rap", "r&b/soul", "singer/songwriter", "ブロック", "日本語ロック日本語", "unknown"])
      expect(needsAiTagging(entry([tag, "unknown-a", "unknown-b"])), tag).toBe(resolveAiTags([tag]).length === 0);
  });
  it("uses recommender title-artist keys", () => {
    const song = entry().track;
    expect(aiCacheKey({ ...song, title: "Dummy Song (Official MV)" })).toBe("ta:dummy artist|dummy song");
    expect(aiCacheKey({ ...song, artist: "" })).toBeUndefined();
  });
  it("excludes Spotify tracks and tracks resolved to YouTube from request payloads", () => {
    const spotifyId = "DummySpotifyTrackId002";
    const youtube = entry();
    const spotify = entry([], { track: { ...youtube.track, id: `sp:${spotifyId}`, youtubeId: undefined } });
    const resolved = entry([], { track: { ...youtube.track, spotifyId } });
    const merged = entry([], { aliasKeys: [`sp:${spotifyId}`] });
    const sourced = entry([], { source: "Spotify" });
    const staleLink = { ...resolved, userYouTubeId: "dummyVid002" };
    // A user-supplied YouTube link does not clear Spotify provenance: the row still holds Spotify title, artist and tags.
    const linked = { ...resolved, userYouTubeId: youtube.track.youtubeId };
    const linkedSpotifyRow = { ...spotify, track: { ...spotify.track, youtubeId: "dummyVid003" }, userYouTubeId: "dummyVid003" };
    const linkedAlias = { ...merged, userYouTubeId: youtube.track.youtubeId };
    const linkedSource = { ...sourced, userYouTubeId: youtube.track.youtubeId };
    const restricted = [spotify, resolved, merged, sourced, staleLink, linked, linkedSpotifyRow, linkedAlias, linkedSource];
    expect(aiBatches(restricted)).toEqual([]);
    expect(aiBatches([...restricted, youtube])).toEqual([[youtube]]);
    for (const item of restricted) {
      expect(() => buildTaggingMessages([youtube, item])).toThrow();
      expect(() => buildNameMessages([youtube, item])).toThrow();
    }
  });

  it("sends only song metadata and a title-fallback flag", () => {
    const messages = buildTaggingMessages([entry([], { aiTitleFallback: true }), entry(["rock"])]);
    expect(messages[0].content).toContain('"j-pop"');
    const vocabulary = messages[0].content.split("\n").map(line => {
      try { return JSON.parse(line); } catch { return undefined; }
    }).find(Array.isArray);
    expect(vocabulary).toEqual(TAG_CANONICAL_NAMES);
    expect(vocabulary).not.toContain("lofi");
    expect(vocabulary).not.toContain("rnb");
    expect(JSON.parse(messages[1].content)).toEqual({ tracks: [
      { i: 0, artist: "Dummy Artist", title: "Dummy Song", tags: [], resolveTitle: true },
      { i: 1, artist: "Dummy Artist", title: "Dummy Song", tags: ["rock"], resolveTitle: false },
    ] });
    expect(() => buildTaggingMessages([])).toThrow();
    expect(() => buildTaggingMessages(Array.from({ length: 11 }, () => entry()))).toThrow();
  });
});

describe("AI hourly rate reservation", () => {
  it("allows sixty requests and counts retries in the same budget", () => {
    let history: number[] = [];
    for (let i = 0; i < 60; i++) history = reserveAiRequest(history, 1000)!;
    expect(history).toHaveLength(60);
    expect(reserveAiRequest(history, 1000)).toBeUndefined();
    expect(reserveAiRequest(history, 3_601_000)).toEqual([3_601_000]);
  });
  it("prunes expired, invalid, and future timestamps", () => {
    expect(reserveAiRequest([NaN, Infinity, 10_000, 1, -3_600_000], 100)).toEqual([1, 100]);
  });
});
