import { describe, expect, it } from "vitest";
import type { LibraryEntry } from "../src/core/types";
import { aiBatches, aiCacheKey, AI_RESPONSE_LIMIT, buildTaggingMessages, extractAiJson, InvalidAiResponseError, needsAiTagging, parseTaggingResponse, reserveAiRequest } from "../src/shared/ai-tagging";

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
    expect(parseTaggingResponse(JSON.stringify({ tracks: [{ i: 0, tags }] }), 1)).toEqual([{ i: 0, tags: ["j-pop", "anisong", "rock", "upbeat", "dance"] }]);
  });
  it("bounds optional title suggestions and requires artist and title together", () => {
    expect(parseTaggingResponse(JSON.stringify({ tracks: [{ i: 0, tags: [], artist: "x".repeat(121), title: "Song" }] }), 1)).toEqual([{ i: 0, tags: [] }]);
    expect(parseTaggingResponse(JSON.stringify({ tracks: [{ i: 0, tags: [], title: "Song" }] }), 1)).toEqual([{ i: 0, tags: [] }]);
  });
});

describe("AI work selection", () => {
  it("selects sparse or lexicon-free tags and excludes checked entries", () => {
    expect(needsAiTagging(entry())).toBe(true);
    expect(needsAiTagging(entry(["rock", "upbeat"]))).toBe(true);
    expect(needsAiTagging(entry(["unknown", "misc", "dummy"]))).toBe(true);
    expect(needsAiTagging(entry(["constructor", "__proto__", "dummy"]))).toBe(true);
    expect(needsAiTagging(entry(["rock", "upbeat", "happy"]))).toBe(false);
    expect(needsAiTagging(entry([], { aiCheckedAt: 0 }))).toBe(false);
  });
  it("splits selected tracks into batches of ten", () => {
    const entries = Array.from({ length: 23 }, () => entry());
    expect(aiBatches([...entries, entry([], { aiCheckedAt: 1 })]).map(batch => batch.length)).toEqual([10, 10, 3]);
    expect(aiBatches([])).toEqual([]);
  });
  it("uses recommender title-artist keys", () => {
    const song = entry().track;
    expect(aiCacheKey({ ...song, title: "Dummy Song (Official MV)" })).toBe("ta:dummy artist|dummy song");
    expect(aiCacheKey({ ...song, artist: "" })).toBeUndefined();
  });
  it("sends only song metadata and a title-fallback flag", () => {
    const messages = buildTaggingMessages([entry([], { aiTitleFallback: true }), entry(["rock"])]);
    expect(messages[0].content).toContain('"j-pop"');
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
