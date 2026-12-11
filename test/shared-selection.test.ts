import { expect, it } from "vitest";
import { friendShare } from "../src/background/friends";
import { selectSharedEntries } from "../src/background/shared-selection";
import { entryRating } from "../src/core/features";
import type { LibraryEntry } from "../src/core/types";
import { sharedLibraryFixture } from "./fixtures/shared-library";

it("selects the same shared tracks and order after input reordering", () => {
  const library = sharedLibraryFixture(1000, "mixed");
  const before = structuredClone(library);
  const selected = selectSharedEntries(library);
  expect(selected).toHaveLength(150);
  expect(selectSharedEntries(library)).toEqual(selected);
  expect(selectSharedEntries(library.slice().reverse())).toEqual(selected);
  expect(library).toEqual(before);
});

it("excludes private, disliked, zero-rated, AI, and unidentified tracks", () => {
  const [entry] = sharedLibraryFixture(2, "mixed").filter(item => item.track.youtubeId);
  const eligible: LibraryEntry = { ...entry, liked: true, disliked: false, shared: true };
  const cases: LibraryEntry[] = [
    eligible,
    { ...eligible, shared: false, track: { ...eligible.track, id: "private" } },
    { ...eligible, disliked: true, track: { ...eligible.track, id: "disliked" } },
    { ...eligible, liked: false, plays: 0, skips: 5, track: { ...eligible.track, id: "zero-rated" } },
    { ...eligible, track: { ...eligible.track, id: "ai", localAudioId: "dummy-ai" } },
    { ...eligible, track: { ...eligible.track, id: "manual", youtubeId: undefined } },
  ];
  expect(entryRating(cases[3])).toBe(0);
  expect(selectSharedEntries(cases)).toEqual([eligible]);
});

it("keeps Spotify-derived entries out of sharing even after a YouTube link is attached", () => {
  const [entry] = sharedLibraryFixture(2, "mixed").filter(item => item.track.youtubeId);
  const eligible = { ...entry, liked: true, disliked: false, shared: true };
  const resolved = { ...eligible, track: { ...eligible.track, spotifyId: "dummySpotify" } };
  const restricted = [
    { ...eligible, track: { ...eligible.track, id: "sp:dummySpotify", youtubeId: undefined } },
    { ...eligible, source: "Spotify" },
    { ...eligible, aliasKeys: ["sp:dummySpotify"] },
    resolved,
  ];
  expect(selectSharedEntries(restricted)).toEqual([]);
  const linked = { ...resolved, userYouTubeId: resolved.track.youtubeId };
  const linkedAlias = { ...eligible, aliasKeys: ["sp:dummySpotify"], userYouTubeId: eligible.track.youtubeId };
  const linkedSource = { ...eligible, source: "Spotify", userYouTubeId: eligible.track.youtubeId };
  expect(selectSharedEntries([...restricted, linked, linkedAlias, linkedSource])).toEqual([]);
  expect(friendShare([...restricted, linked, linkedAlias, linkedSource])).toEqual([]);
  expect(selectSharedEntries([...restricted, linked, eligible])).toEqual([eligible]);
});

it("preserves the representative set for playback changes inside a selection band", () => {
  const library = sharedLibraryFixture(1000, "shift").map(entry => ({ ...entry, plays: 6, skips: 2 }));
  const selected = selectSharedEntries(library).map(entry => entry.track.id);
  const changed = library.map(entry => ({ ...entry, plays: 7, skips: 3 }));
  expect(selectSharedEntries(changed).map(entry => entry.track.id)).toEqual(selected);
});

it("keeps the same 150 eligible tracks when play counts rise uniformly across bands", () => {
  const library = sharedLibraryFixture(400, "shift").map((entry, index) => ({
    ...entry, plays: index % 2 ? 2 : 5, skips: 0,
  }));
  const selected = selectSharedEntries(library);
  const changed = selectSharedEntries(library.map(entry => ({ ...entry, plays: entry.plays + 1 })));
  expect(selected).toHaveLength(150);
  expect(changed).toHaveLength(150);
  expect(changed.every(entry => entry.shared && !entry.disliked && entryRating(entry) > 0 && entry.track.youtubeId)).toBe(true);
  expect(changed.filter(entry => !selected.some(before => before.track.id === entry.track.id))).toHaveLength(0);
});

it("breaks representative ties by track ID and admits a track that moves up a play band", () => {
  const [entry] = sharedLibraryFixture(2, "mixed").filter(item => item.track.youtubeId);
  const library = Array.from({ length: 151 }, (_, index) => ({ ...entry,
    track: { ...entry.track, id: `dummy-${String(index).padStart(3, "0")}` },
    liked: true, disliked: false, shared: true, plays: 0, skips: 0, addedAt: 1,
  }));
  expect(selectSharedEntries(library.slice().reverse()).map(item => item.track.id)).toEqual(library.slice(0, 150).map(item => item.track.id));
  const promoted = { ...library[150], plays: 3 };
  const changed = selectSharedEntries([...library.slice(0, 150), promoted]);
  expect(changed.map(item => item.track.id)).toEqual([...library.slice(0, 149), promoted].map(item => item.track.id));
});

it("retains close incumbents after a library-wide play shift and admits clear upgrades", () => {
  const [entry] = sharedLibraryFixture(2, "mixed").filter(item => item.track.youtubeId);
  const library = Array.from({ length: 170 }, (_, index) => ({
    ...entry, track: { ...entry.track, id: `dummy-${index}` },
    liked: true, disliked: false, shared: true, plays: index < 150 ? 0 : 2, skips: 0, addedAt: 170 - index,
  }));
  const ids = (entries: LibraryEntry[]) => entries.map(item => item.track.id);
  const previousIds = ids(selectSharedEntries(library));
  const shifted = library.map((item, index) => ({ ...item, plays: item.plays + (index < 150 ? 1 : 2) }));
  const replacements = (entries: LibraryEntry[]) => ids(entries).filter(id => !previousIds.includes(id)).length;
  expect(replacements(selectSharedEntries(shifted))).toBe(20);
  const retained = selectSharedEntries(shifted, previousIds);
  expect(retained).toHaveLength(150);
  expect(replacements(retained)).toBe(0);
  expect(selectSharedEntries(shifted.slice().reverse(), previousIds)).toEqual(retained);

  const promoted = { ...shifted[150], plays: 10 };
  const withPromotion = shifted.map(item => item.track.id === promoted.track.id ? promoted : item);
  const updated = selectSharedEntries(withPromotion, previousIds);
  expect(updated).toHaveLength(150);
  expect(replacements(updated)).toBe(1);
  expect(updated).toContain(promoted);

  const unsharedId = updated[0].track.id;
  const withUnshared = withPromotion.map(item => item.track.id === unsharedId ? { ...item, shared: false } : item);
  const afterUnsharing = selectSharedEntries(withUnshared, ids(updated));
  expect(afterUnsharing).toHaveLength(150);
  expect(ids(afterUnsharing)).not.toContain(unsharedId);
});
