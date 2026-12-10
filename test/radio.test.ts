import { describe, expect, it } from "vitest";
import { canStartRadio, pickRadioTracks, rankRadioCandidates, type RadioFriendTrack, type RadioInput } from "../src/core/radio";
import { normalizeTag } from "../src/core/features";
import { trackKeys } from "../src/core/recommender";
import type { LibraryEntry, Recommendation, Track } from "../src/core/types";

const track = (id: string, tags: string[], artist: string, extra: Partial<Track> = {}): Track =>
  ({ id, title: `title ${id}`, artist, tags, ...extra });
const entry = (item: Track, extra: Partial<LibraryEntry> = {}): LibraryEntry =>
  ({ track: item, liked: false, disliked: false, plays: 0, skips: 0, shared: false, addedAt: 1, ...extra });
const rec = (item: Track): Recommendation => ({ track: item, score: 1, likedBy: 0, reasons: [] });
const friend = (...tracks: RadioFriendTrack[]) => ({ tracks });

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const base = (overrides: Partial<RadioInput>): RadioInput => ({
  seed: { kind: "taste" },
  library: [],
  recommendations: [],
  friends: [],
  history: [],
  queueTail: [],
  count: 10,
  random: seeded(1),
  ...overrides,
});

/** Many tracks across several artists and two genres. */
function widePool(): LibraryEntry[] {
  const out: LibraryEntry[] = [];
  for (let a = 0; a < 6; a++) {
    for (let i = 0; i < 4; i++) out.push(entry(track(`dummy-${a}-${i}`, [a % 2 ? "jazz" : "rock"], `dummy artist ${a}`)));
  }
  return out;
}

describe("ranking by seed", () => {
  const close = track("dummy-close", ["jazz", "piano"], "dummy artist b");
  const far = track("dummy-far", ["metal"], "dummy artist c");

  it("track seed ranks cosine-close tracks first and excludes the seed itself", () => {
    const seedTrack = track("dummy-seed", ["jazz", "piano"], "dummy artist a");
    const input = base({ seed: { kind: "track", track: seedTrack }, library: [entry(seedTrack), entry(far)], recommendations: [rec(close)] });
    expect(rankRadioCandidates(input).map(c => c.track.id)).toEqual([close.id, far.id]);
    const first = pickRadioTracks({ ...input, count: 1, random: () => 0 });
    expect(first.tracks.map(t => t.id)).toEqual([close.id]);
  });

  it("artist seed averages that artist's tracks from library and friends", () => {
    const own = track("dummy-own", ["jazz"], "Dummy Seed Artist");
    const fromFriend = track("dummy-friend", ["piano"], "dummy seed artist");
    const input = base({
      seed: { kind: "artist", artist: "DUMMY SEED ARTIST" },
      library: [entry(own), entry(far)],
      recommendations: [rec(close)],
      friends: [friend({ track: fromFriend, liked: false })],
    });
    const ranked = rankRadioCandidates(input).map(c => c.track.id);
    expect(ranked.indexOf(close.id)).toBeLessThan(ranked.indexOf(far.id));
  });

  it("taste seed uses the library taste profile", () => {
    const liked = [0, 1, 2].map(i => entry(track(`dummy-liked-${i}`, ["jazz", "piano"], `dummy liked ${i}`), { liked: true }));
    const input = base({ library: liked, recommendations: [rec(far), rec(close)] });
    const ranked = rankRadioCandidates(input).map(c => c.track.id);
    expect(ranked.indexOf(close.id)).toBeLessThan(ranked.indexOf(far.id));
  });

  it("weighted picks favour high scores across many random seeds", () => {
    const seedTrack = track("dummy-seed", ["jazz"], "dummy artist z");
    const good = [0, 1, 2].map(i => rec(track(`dummy-good-${i}`, ["jazz"], `dummy good ${i}`)));
    const bad = [0, 1, 2].map(i => rec(track(`dummy-bad-${i}`, ["metal"], `dummy bad ${i}`)));
    let goodFirst = 0;
    for (let s = 1; s <= 50; s++) {
      const result = pickRadioTracks(base({ seed: { kind: "track", track: seedTrack }, recommendations: [...bad, ...good], count: 1, random: seeded(s) }));
      if (result.tracks[0].id.startsWith("dummy-good")) goodFirst++;
    }
    expect(goodFirst).toBeGreaterThan(45);
  });

  it("likes add score, friend likes add less, heavy skips subtract", () => {
    const t = (id: string) => track(id, ["rock"], `dummy ${id}`);
    const input = base({
      seed: { kind: "track", track: track("dummy-seed", ["rock"], "dummy seed") },
      library: [entry(t("dummy-liked"), { liked: true }), entry(t("dummy-plain")), entry(t("dummy-skipped"), { skips: 5, plays: 1 })],
      friends: [friend({ track: t("dummy-friend-liked"), liked: true })],
    });
    expect(rankRadioCandidates(input).map(c => c.track.id)).toEqual(["dummy-liked", "dummy-friend-liked", "dummy-plain", "dummy-skipped"]);
  });
});

describe("exclusions", () => {
  it("never returns disliked tracks, whichever source they come from", () => {
    const disliked = track("yt:dummyDisliked", ["rock"], "dummy hated", { youtubeId: "dummyDisliked" });
    const viaRec = track("sp:dummyDislikedSp", ["rock"], "dummy hated", { title: disliked.title, spotifyId: "dummyDislikedSp" });
    const viaFriend = track("sp:dummyOther", ["rock"], "dummy hated2", { youtubeId: "dummyDisliked" });
    const input = base({
      library: [entry(disliked, { disliked: true }), ...widePool()],
      recommendations: [rec(viaRec)],
      friends: [friend({ track: viaFriend, liked: true })],
      count: 30,
    });
    const ids = pickRadioTracks(input).tracks.map(t => t.id);
    expect(ids).toHaveLength(24);
    for (const id of [disliked.id, viaRec.id, viaFriend.id]) expect(ids).not.toContain(id);
  });

  it("skips history tracks and other IDs of the same song", () => {
    const played = track("yt:dummyPlayed", ["rock"], "dummy played", { youtubeId: "dummyPlayed" });
    const sameBySpotify = track("sp:dummyPlayedSp", ["rock"], "dummy played x", { youtubeId: "dummyPlayed" });
    const sameByTitle = track("sp:dummyPlayedTa", ["rock"], "dummy played");
    sameByTitle.title = played.title;
    const result = pickRadioTracks(base({
      library: widePool(),
      recommendations: [rec(sameBySpotify)],
      friends: [friend({ track: sameByTitle, liked: false })],
      history: [trackKeys(played)],
      count: 20,
    }));
    expect(result.relaxation).toBe("none");
    const ids = result.tracks.map(t => t.id);
    expect(ids).not.toContain(sameBySpotify.id);
    expect(ids).not.toContain(sameByTitle.id);
  });

  it("excludes friend tracks that only exist as local audio", () => {
    const local = track("dummy-local", ["rock"], "dummy local", { localAudioId: "dummy-audio" });
    const ok = track("dummy-remote", ["rock"], "dummy remote");
    const ranked = rankRadioCandidates(base({ friends: [friend({ track: local, liked: true }, { track: ok, liked: false })] }));
    expect(ranked.map(c => c.track.id)).toEqual([ok.id]);
  });

  it("does not use recommendation or friend candidates when they are empty", () => {
    const ranked = rankRadioCandidates(base({ library: widePool() }));
    expect(ranked.every(c => c.sources.length === 1 && c.sources[0] === "library")).toBe(true);
    const withOthers = rankRadioCandidates(base({
      library: widePool(),
      recommendations: [rec(track("dummy-r", ["rock"], "dummy r"))],
      friends: [friend({ track: track("dummy-f", ["rock"], "dummy f"), liked: false })],
    }));
    expect(withOthers.flatMap(c => c.sources)).toEqual(expect.arrayContaining(["recommendations", "friends"]));
  });

  it("merges duplicates and prefers the copy with a YouTube ID", () => {
    const own = track("sp:dummyMerge", ["rock"], "dummy merge", { spotifyId: "dummyMerge" });
    const withYt = track("yt:dummyMergeYt", ["rock"], "dummy merge", { youtubeId: "dummyMergeYt", spotifyId: "dummyMerge" });
    const ranked = rankRadioCandidates(base({ library: [entry(own)], friends: [friend({ track: withYt, liked: false })] }));
    expect(ranked).toHaveLength(1);
    expect(ranked[0].track.id).toBe(withYt.id);
    expect(ranked[0].sources).toEqual(["library", "friends"]);
  });

  it("keeps the current track out even after every relaxation", () => {
    const current = track("dummy-current", ["rock"], "dummy cur");
    const other = track("dummy-other", ["rock"], "dummy cur");
    const result = pickRadioTracks(base({ library: [entry(current), entry(other)], current, history: [trackKeys(other)], count: 5 }));
    expect(result.tracks.map(t => t.id)).toEqual([other.id]);
    expect(result.relaxation).toBe("history-all");
  });
});

describe("artist spacing", () => {
  it("track/taste radio keeps the same artist out of the last 3 slots, including the queue tail", () => {
    const tail = [track("dummy-tail-0", ["rock"], "dummy artist 0"), track("dummy-tail-1", ["rock"], "dummy artist 1")];
    for (let s = 1; s <= 20; s++) {
      const result = pickRadioTracks(base({ library: widePool(), queueTail: tail, count: 12, random: seeded(s) }));
      expect(result.relaxation).toBe("none");
      const sequence = [...tail, ...result.tracks].map(t => normalizeTag(t.artist));
      for (let i = tail.length; i < sequence.length; i++) {
        expect(sequence.slice(Math.max(0, i - 3), i)).not.toContain(sequence[i]);
      }
    }
  });

  it("artist radio never repeats an artist back to back and caps the seed artist at 40%", () => {
    const seedArtist = "Dummy Seed Artist";
    const library = [
      ...Array.from({ length: 8 }, (_, i) => entry(track(`dummy-seed-${i}`, ["rock"], seedArtist), { liked: true })),
      ...widePool(),
    ];
    const tail = [track("dummy-tail", ["rock"], "dummy artist 3")];
    for (let s = 1; s <= 20; s++) {
      const result = pickRadioTracks(base({ seed: { kind: "artist", artist: seedArtist }, library, queueTail: tail, count: 10, random: seeded(s) }));
      expect(result.relaxation).toBe("none");
      expect(result.tracks).toHaveLength(10);
      const sequence = [...tail, ...result.tracks].map(t => normalizeTag(t.artist));
      for (let i = 1; i < sequence.length; i++) expect(sequence[i]).not.toBe(sequence[i - 1]);
      expect(result.tracks.filter(t => t.artist === seedArtist).length).toBeLessThanOrEqual(4);
    }
  });
});

describe("determinism", () => {
  it("same random gives the same result; a different random changes it", () => {
    const input = (seed: number) => base({ library: widePool(), random: seeded(seed) });
    const a = pickRadioTracks(input(7)).tracks.map(t => t.id);
    expect(pickRadioTracks(input(7)).tracks.map(t => t.id)).toEqual(a);
    expect(pickRadioTracks(input(8)).tracks.map(t => t.id)).not.toEqual(a);
  });
});

describe("relaxation order", () => {
  const sixArtists = () => Array.from({ length: 6 }, (_, i) => entry(track(`dummy-h-${i}`, ["rock"], `dummy hist ${i}`)));

  it("relaxes artist spacing first", () => {
    const library = [
      ...Array.from({ length: 5 }, (_, i) => entry(track(`dummy-same-${i}`, ["rock"], "dummy single"))),
      entry(track("dummy-other", ["rock"], "dummy other")),
    ];
    const result = pickRadioTracks(base({ library, count: 3 }));
    expect(result.tracks).toHaveLength(3);
    expect(result.relaxation).toBe("artist-spacing");
  });

  it("then lets the older half of history back in", () => {
    const library = sixArtists();
    const history = library.map(e => trackKeys(e.track));
    const result = pickRadioTracks(base({ library, history, count: 3 }));
    expect(result.relaxation).toBe("history-older-half");
    expect(result.tracks.map(t => t.id).sort()).toEqual(history.slice(0, 3).map(keys => keys[0]));
  });

  it("then lets all history back in", () => {
    const library = sixArtists();
    const history = library.map(e => trackKeys(e.track));
    const result = pickRadioTracks(base({ library, history, count: 5 }));
    expect(result.relaxation).toBe("history-all");
    expect(result.tracks).toHaveLength(5);
    expect(result.tracks.slice(0, 3).map(t => t.id).sort()).toEqual(history.slice(0, 3).map(keys => keys[0]));
  });

  it("returns an empty list when nothing is left", () => {
    const only = track("dummy-only", ["rock"], "dummy only");
    expect(pickRadioTracks(base({ library: [entry(only, { disliked: true })] })).tracks).toEqual([]);
    expect(pickRadioTracks(base({})).tracks).toEqual([]);
  });
});

describe("canStartRadio", () => {
  it("needs at least 5 deduplicated candidates", () => {
    const four = Array.from({ length: 4 }, (_, i) => entry(track(`dummy-c-${i}`, ["rock"], `dummy c ${i}`)));
    const duplicate = rec({ ...four[0].track, id: "sp:dummyDup" });
    expect(canStartRadio(base({ library: four, recommendations: [duplicate] }))).toBe(false);
    expect(canStartRadio(base({ library: [...four, entry(track("dummy-c-4", ["rock"], "dummy c 4"))] }))).toBe(true);
  });
});

describe("review follow-ups", () => {
  const noRepeats = (tracks: readonly Track[], tail: readonly Track[] = []) => {
    const sequence = [...tail, ...tracks].map(t => normalizeTag(t.artist));
    for (let i = 1; i < sequence.length; i++) expect(sequence[i]).not.toBe(sequence[i - 1]);
  };

  it("artist radio keeps the seed artist from repeating even after the other artists run out", () => {
    const seedArtist = "dummy seed artist";
    const library = [
      ...Array.from({ length: 10 }, (_, i) => entry(track(`dummy-s-${i}`, ["rock"], seedArtist), { liked: true })),
      entry(track("dummy-x", ["rock"], "dummy x")),
      entry(track("dummy-y", ["rock"], "dummy y")),
    ];
    for (let s = 1; s <= 20; s++) {
      const result = pickRadioTracks(base({ seed: { kind: "artist", artist: seedArtist }, library, count: 10, random: seeded(s) }));
      noRepeats(result.tracks);
      const ids = result.tracks.map(t => t.id);
      expect(ids).toEqual(expect.arrayContaining(["dummy-x", "dummy-y"]));
      expect(result.tracks.filter(t => t.artist === seedArtist).length).toBeLessThanOrEqual(4);
    }
  });

  it("artist radio with enough other tracks holds the 40% cap with strict spacing on every pick", () => {
    const seedArtist = "dummy seed artist";
    const library = [
      ...Array.from({ length: 10 }, (_, i) => entry(track(`dummy-s-${i}`, ["rock"], seedArtist), { liked: true })),
      ...Array.from({ length: 6 }, (_, i) => entry(track(`dummy-o-${i}`, ["rock"], `dummy other ${i}`))),
    ];
    for (let s = 1; s <= 20; s++) {
      const result = pickRadioTracks(base({ seed: { kind: "artist", artist: seedArtist }, library, count: 10, random: seeded(s) }));
      expect(result.tracks).toHaveLength(10);
      noRepeats(result.tracks);
      expect(result.tracks.filter(t => t.artist === seedArtist).length).toBeLessThanOrEqual(4);
    }
  });

  it("after letting the older half of history back in, still separates artists when possible", () => {
    const a = Array.from({ length: 3 }, (_, i) => entry(track(`dummy-a-${i}`, ["rock"], "dummy a")));
    const b = Array.from({ length: 2 }, (_, i) => entry(track(`dummy-b-${i}`, ["rock"], "dummy b")));
    const c = Array.from({ length: 2 }, (_, i) => entry(track(`dummy-c-${i}`, ["rock"], "dummy c")));
    const history = [...b, ...c].map(e => trackKeys(e.track));
    for (let s = 1; s <= 20; s++) {
      const result = pickRadioTracks(base({ library: [...a, ...b, ...c], history, count: 5, random: seeded(s) }));
      expect(result.relaxation).toBe("history-older-half");
      expect(result.tracks).toHaveLength(5);
      noRepeats(result.tracks);
    }
  });

  it("artist radio with count 1-2 can still play the seed artist", () => {
    const seedArtist = "dummy seed artist";
    const library = [
      ...Array.from({ length: 3 }, (_, i) => entry(track(`dummy-s-${i}`, ["rock"], seedArtist), { liked: true })),
      ...Array.from({ length: 3 }, (_, i) => entry(track(`dummy-o-${i}`, ["metal"], `dummy other ${i}`))),
    ];
    for (const count of [1, 2]) {
      const result = pickRadioTracks(base({ seed: { kind: "artist", artist: seedArtist }, library, count, random: () => 0 }));
      expect(result.tracks[0].artist).toBe(seedArtist);
      expect(result.relaxation).toBe("none");
    }
  });

  it("a blank artist seed cannot start and yields nothing", () => {
    const input = base({ seed: { kind: "artist", artist: "   " }, library: widePool() });
    expect(canStartRadio(input)).toBe(false);
    expect(pickRadioTracks(input)).toEqual({ tracks: [], relaxation: "none", candidateCount: 0 });
  });

  it("returns nothing for zero, negative, or NaN counts", () => {
    for (const count of [0, -3, Number.NaN]) {
      expect(pickRadioTracks(base({ library: widePool(), count })).tracks).toEqual([]);
    }
  });

  it("reports the deduplicated candidate count", () => {
    const dup = rec({ ...widePool()[0].track, id: "sp:dummyDupCount" });
    const result = pickRadioTracks(base({ library: widePool(), recommendations: [dup], count: 3 }));
    expect(result.candidateCount).toBe(24);
  });

  it("treats a non-finite random value as 0", () => {
    const library = widePool();
    const viaNaN = pickRadioTracks(base({ library, count: 1, random: () => Number.NaN })).tracks;
    const viaZero = pickRadioTracks(base({ library, count: 1, random: () => 0 })).tracks;
    expect(viaNaN).toEqual(viaZero);
  });

  it("uses library alias keys for disliked matching and history", () => {
    const hated = entry(track("yt:dummyHated", ["rock"], "dummy hated", { youtubeId: "dummyHated" }), { disliked: true, aliasKeys: ["sp:dummyHatedAlias"] });
    const viaAlias = rec(track("sp:dummyHatedAlias", ["rock"], "dummy unrelated"));
    const played = entry(track("yt:dummyPlayedA", ["rock"], "dummy played a", { youtubeId: "dummyPlayedA" }), { aliasKeys: ["sp:dummyPlayedAlias"] });
    const playedElsewhere = rec(track("sp:dummyPlayedAlias", ["rock"], "dummy unrelated 2"));
    const ranked = rankRadioCandidates(base({ library: [hated, played, ...widePool()], recommendations: [viaAlias, playedElsewhere] }));
    const ids = ranked.map(c => c.track.id);
    expect(ids).not.toContain(viaAlias.track.id);
    expect(ids).not.toContain(playedElsewhere.track.id);
    const merged = ranked.find(c => c.track.id === played.track.id)!;
    expect(merged.sources).toEqual(["library", "recommendations"]);
    const result = pickRadioTracks(base({ library: [played, ...widePool()], recommendations: [playedElsewhere], history: [trackKeys(playedElsewhere.track)], count: 24 }));
    expect(result.relaxation).toBe("none");
    expect(result.tracks.map(t => t.id)).not.toContain(played.track.id);
  });

  it("matches local-audio (AI) tracks by ID only", () => {
    const ai = entry(track("ai:dummy-song", ["rock"], "dummy same"), {});
    ai.track.localAudioId = "dummy-audio-1";
    const realSong = rec(track("yt:dummyReal", ["rock"], "dummy same", { title: ai.track.title, youtubeId: "dummyReal" }));
    const ranked = rankRadioCandidates(base({ library: [ai], recommendations: [realSong] }));
    expect(ranked.map(c => c.track.id).sort()).toEqual([ai.track.id, realSong.track.id].sort());
  });

  it("merges duplicates: likes via some, plays and skips summed, tags unioned", () => {
    const one = entry(track("sp:dummyM", ["rock"], "dummy m", { spotifyId: "dummyM" }), { skips: 2, plays: 0 });
    const two = entry(track("yt:dummyMYt", ["jazz"], "dummy m", { youtubeId: "dummyMYt", spotifyId: "dummyM" }), { skips: 2, plays: 0, liked: true });
    const plain = entry(track("dummy-plain-m", ["rock", "jazz"], "dummy m2"), { liked: true });
    const ranked = rankRadioCandidates(base({ seed: { kind: "track", track: track("dummy-seed-m", ["rock", "jazz"], "dummy seed m") }, library: [one, two, plain] }));
    const merged = ranked.find(c => c.track.id === "yt:dummyMYt")!;
    expect(merged.track.tags.sort()).toEqual(["jazz", "rock"]);
    // Liked (+0.15) but 4 skips > 0 plays (-0.3): ranks below the unskipped liked track.
    expect(ranked.map(c => c.track.id)).toEqual(["dummy-plain-m", "yt:dummyMYt"]);
    expect(merged.score).toBeCloseTo(ranked[0].score - 0.3, 1);
  });
});
