import { describe, expect, it } from "vitest";
import { LISTENING_SUMMARY_TOP, summarizeListening } from "../src/core/listening-summary";
import type { ListeningSummaryInput } from "../src/core/listening-summary";
import type { LibraryEntry, Track } from "../src/core/types";

const track = (id: string, title: string, artist: string, tags: string[] = []): Track =>
  ({ id: `yt:${id}`, youtubeId: id, title, artist, tags });
const entry = (item: Track, addedAt = 0, aliasKeys?: string[]): LibraryEntry =>
  ({ track: item, liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt, ...(aliasKeys ? { aliasKeys } : {}) });

const now = new Date(2026, 11, 20, 12, 0).getTime();
const base = (patch: Partial<ListeningSummaryInput>): ListeningSummaryInput => ({
  period: { kind: "month", year: 2026, month: 12 }, months: {}, tracks: {}, library: [],
  startedAt: new Date(2025, 5, 15, 9, 0).getTime(), now, ...patch,
});

describe("listening summary", () => {
  it("counts plays, songs, artists and added songs of a month", () => {
    const a = track("dummyVid001", "Alpha", "Band A", ["rock"]);
    const b = track("dummyVid002", "Beta", "band a", ["Rock", "jazz"]);
    const c = track("dummyVid003", "Gamma", "Band C", ["jazz"]);
    const summary = summarizeListening(base({
      months: {
        "2026-11": { "2026-11-30": { "yt:dummyVid001": 9 } },
        "2026-12": { "2026-12-01": { "yt:dummyVid001": 2, "yt:dummyVid002": 1 }, "2026-12-05": { "yt:dummyVid003": 3, "yt:dummyVid002": 1 } },
      },
      library: [entry(a, new Date(2026, 10, 30, 23, 59).getTime()), entry(b, new Date(2026, 11, 1, 0, 0).getTime()), entry(c, new Date(2027, 0, 1).getTime())],
    }));
    expect(summary).toMatchObject({ totalPlays: 7, trackCount: 3, artistCount: 2, addedCount: 1 });
    expect(summary.topTracks.map(item => [item.title, item.plays, item.lastDate])).toEqual([
      ["Gamma", 3, "2026-12-05"], ["Beta", 2, "2026-12-05"], ["Alpha", 2, "2026-12-01"],
    ]);
    // Artists merge with the radio's normalization; the display name is taken from the top song.
    expect(summary.topArtists).toEqual([
      { name: "band a", plays: 4, lastDate: "2026-12-05" },
      { name: "Band C", plays: 3, lastDate: "2026-12-05" },
    ]);
    expect(summary.topTags.map(item => [item.name, item.plays])).toEqual([["jazz", 5], ["rock", 4]]);
  });

  it("computes a year from the daily data of every month in it", () => {
    const a = track("dummyVid001", "Alpha", "Band A");
    const summary = summarizeListening(base({
      period: { kind: "year", year: 2026 },
      months: {
        "2025-12": { "2025-12-31": { "yt:dummyVid001": 5 } },
        "2026-01": { "2026-01-01": { "yt:dummyVid001": 1 } },
        "2026-12": { "2026-12-31": { "yt:dummyVid001": 2 } },
      },
      library: [entry(a)],
    }));
    expect(summary).toMatchObject({ totalPlays: 3, trackCount: 1, topTracks: [{ title: "Alpha", plays: 3, lastDate: "2026-12-31" }] });
  });

  it("merges another ID of the same song for display without rewriting the log", () => {
    const current = track("dummyVid001", "Alpha", "Band A");
    const summary = summarizeListening(base({
      months: { "2026-12": { "2026-12-02": { "sp:dummySpotify01": 2, "yt:dummyVid001": 1 } } },
      tracks: { "sp:dummySpotify01": { title: "Alpha (old)", artist: "Band A", tags: [] } },
      library: [entry(current, 0, ["sp:dummySpotify01"])],
    }));
    expect(summary.trackCount).toBe(1);
    expect(summary.topTracks).toEqual([{ keys: ["sp:dummySpotify01", "yt:dummyVid001"], title: "Alpha", artist: "Band A", tags: [],
      plays: 3, lastDate: "2026-12-02", inLibrary: true, track: current }]);
  });

  it("merges removed songs by their snapshot and keeps them in the summary", () => {
    const summary = summarizeListening(base({
      months: { "2026-12": { "2026-12-02": { "yt:dummyVid001": 1, "sp:dummySpotify01": 1 }, "2026-12-03": { "dummy-ai-song": 4 } } },
      tracks: {
        "yt:dummyVid001": { title: "Removed", artist: "Band R", tags: ["pop"] },
        "sp:dummySpotify01": { title: "Removed", artist: "Band R", tags: [] },
        "dummy-ai-song": { title: "Removed", artist: "", tags: [], local: true },
      },
    }));
    expect(summary.topTracks.map(item => [item.title, item.artist, item.plays, item.inLibrary])).toEqual([
      ["Removed", "", 4, false], ["Removed", "Band R", 2, false],
    ]);
    // An unknown artist is not ranked.
    expect(summary.topArtists).toEqual([{ name: "Band R", plays: 2, lastDate: "2026-12-02" }]);
    expect(summary.artistCount).toBe(1);
  });

  it("orders ties by the latest play date, then by name, and keeps the top 10", () => {
    const counts: Record<string, number> = {};
    const library: LibraryEntry[] = [];
    for (let index = 0; index < 12; index++) {
      const id = `dummyVid0${String(index).padStart(2, "0")}`;
      counts[`yt:${id}`] = 1;
      library.push(entry(track(id, `Song ${String.fromCharCode(76 - index)}`, `Artist ${index}`)));
    }
    const summary = summarizeListening(base({
      months: { "2026-12": { "2026-12-01": counts, "2026-12-09": { "yt:dummyVid011": 1 } } },
      library,
    }));
    expect(summary.topTracks).toHaveLength(LISTENING_SUMMARY_TOP);
    expect(summary.topTracks.map(item => item.title)).toEqual(["Song A", "Song B", "Song C", "Song D", "Song E", "Song F", "Song G", "Song H", "Song I", "Song J"]);
    expect(summary.topTracks[0]).toMatchObject({ plays: 2 });
    expect(summary.topTracks[1]).toMatchObject({ plays: 1 });
  });

  it("uses canonical tag names", () => {
    const summary = summarizeListening(base({
      months: { "2026-12": { "2026-12-01": { "yt:dummyVid001": 1, "yt:dummyVid002": 1 } } },
      library: [entry(track("dummyVid001", "A", "X", ["hip hop"])), entry(track("dummyVid002", "B", "Y", ["hip-hop"]))],
    }));
    expect(summary.topTags).toHaveLength(1);
    expect(summary.topTags[0].plays).toBe(2);
  });

  describe("range", () => {
    it("reports a partial start month, the earliest period and that the future cannot be reached", () => {
      const startedAt = new Date(2026, 10, 15, 9, 0).getTime();
      const started = summarizeListening(base({ period: { kind: "month", year: 2026, month: 11 }, startedAt })).range;
      expect(started).toMatchObject({ startedAt, startDate: "2026-11-15", partial: true, beforeStart: false, current: false, future: false,
        earliest: { kind: "month", year: 2026, month: 11 }, latest: { kind: "month", year: 2026, month: 12 }, canGoEarlier: false, canGoLater: true });
      const current = summarizeListening(base({ startedAt })).range;
      expect(current).toMatchObject({ partial: false, current: true, canGoEarlier: true, canGoLater: false });
      expect(summarizeListening(base({ period: { kind: "month", year: 2027, month: 1 }, startedAt })).range)
        .toMatchObject({ future: true, canGoLater: false });
      expect(summarizeListening(base({ period: { kind: "month", year: 2026, month: 10 }, startedAt })).range)
        .toMatchObject({ beforeStart: true, canGoEarlier: false });
    });

    it("does not mark a period partial when recording started on its first day", () => {
      const startedAt = new Date(2026, 0, 1, 18, 0).getTime();
      expect(summarizeListening(base({ period: { kind: "year", year: 2026 }, startedAt })).range)
        .toMatchObject({ partial: false, earliest: { kind: "year", year: 2026 }, latest: { kind: "year", year: 2026 }, canGoEarlier: false, canGoLater: false });
      expect(summarizeListening(base({ period: { kind: "year", year: 2026 }, startedAt: startedAt + 86_400_000 })).range.partial).toBe(true);
    });

    it("bounds the earliest period by retention", () => {
      const startedAt = new Date(2023, 3, 1).getTime();
      expect(summarizeListening(base({ startedAt })).range.earliest).toEqual({ kind: "month", year: 2025, month: 1 });
      expect(summarizeListening(base({ period: { kind: "year", year: 2026 }, startedAt })).range.earliest).toEqual({ kind: "year", year: 2025 });
    });

    it("treats a log that never started as empty", () => {
      const range = summarizeListening(base({ startedAt: undefined })).range;
      expect(range).toMatchObject({ beforeStart: true, partial: false, canGoEarlier: false, canGoLater: false });
      expect(range.startDate).toBeUndefined();
    });
  });
});
