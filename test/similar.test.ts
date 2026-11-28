import { expect, it, vi } from "vitest";
import { similarTracks } from "../src/core/similar";
import type { LibraryEntry, Recommendation, Track } from "../src/core/types";

const track = (id: string, tags = ["rock"], artist = "dummy artist"): Track => ({ id, title: id, artist, tags });
const entry = (item: Track): LibraryEntry => ({ track: item, liked: false, disliked: false, plays: 0, skips: 0, shared: false, addedAt: 1 });
const recommendation = (item: Track): Recommendation => ({ track: item, score: 1, reasons: [], likedBy: 0 });

it("uses stored library and recommendation candidates and ranks existing content features", () => {
  const reference = track("dummy-reference");
  const close = track("dummy-close");
  const partial = track("dummy-partial", ["rock", "jazz"], "other artist");
  const results = similarTracks(reference, [entry(partial)], [recommendation(close)]);
  expect(results.map(item => item.track.id)).toEqual([close.id, partial.id]);
  expect(results.map(item => item.source)).toEqual(["recommendations", "library"]);
  expect(results[0].score).toBeCloseTo(1);
});

it("excludes the reference and transitive identities across stored provider IDs", () => {
  const reference = { ...track("yt:dummyVid001"), youtubeId: "dummyVid001" };
  const bridge = { ...track("sp:dummySpotify001"), title: "different title", youtubeId: "dummyVid001", spotifyId: "dummySpotify001" };
  const alias = { ...track("sp:dummySpotify001"), title: "another title" };
  expect(similarTracks(reference, [entry(reference), entry(alias)], [recommendation(bridge)])).toEqual([]);
});

it("deduplicates candidates and has deterministic tie order independent of input order", () => {
  const reference = track("dummy-reference");
  const a = track("dummy-a");
  const z = track("dummy-z");
  const library = [entry(z), entry(a)];
  const expected = similarTracks(reference, library, [recommendation(a)]);
  expect(expected.map(item => item.track.id)).toEqual([a.id, z.id]);
  expect(expected[0].source).toBe("library");
  expect(similarTracks(reference, [...library].reverse(), [recommendation(a)])).toEqual(expected);
  expect(similarTracks(reference, library, [], 1)).toHaveLength(1);
});

it("does not mutate metadata or use network APIs", () => {
  const fetch = vi.fn(() => { throw new Error("network forbidden"); });
  vi.stubGlobal("fetch", fetch);
  try {
    const reference = Object.freeze({ ...track("dummy-reference"), tags: Object.freeze(["rock"]) as unknown as string[] });
    const candidate = Object.freeze(track("dummy-candidate"));
    expect(similarTracks(reference, [entry(candidate)], [])).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it("handles empty features, empty candidates and invalid limits", () => {
  const empty = track("dummy-empty", [], "");
  expect(similarTracks(empty, [entry(track("dummy-candidate"))], [])).toEqual([]);
  for (const limit of [0, -1, NaN, Infinity]) expect(similarTracks(track("dummy-reference"), [], [], limit)).toEqual([]);
});
