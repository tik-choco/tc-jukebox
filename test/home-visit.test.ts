import { expect, it } from "vitest";
import { countNewHomeTracks } from "../src/dashboard/home-visit";
import { song } from "./playlist-fixtures";

const previous = { lastSeenAt: 10, seenRecommendationIds: [song(1).id], friendTrackIds: [song(3).id] };
const recommendation = (id: number) => ({ track: song(id), score: 1, likedBy: 1, reasons: [] });
const library = (receivedAt: number, ids: number[]) => ({
  receivedAt,
  rev: 1,
  tracks: ids.map(id => ({ track: song(id), liked: false, plays: 0 })),
});

it("counts unique unseen recommendations and newly received friend songs", () => {
  expect(countNewHomeTracks(previous, [recommendation(1), recommendation(2)], {
    updated: library(11, [2, 3, 4]),
    old: library(10, [5]),
  })).toBe(2);
});

it("returns zero for a first visit, empty inputs, or a revision of known songs", () => {
  expect(countNewHomeTracks(undefined, [recommendation(2)], { friend: library(11, [4]) })).toBe(0);
  expect(countNewHomeTracks(previous, [], {})).toBe(0);
  expect(countNewHomeTracks(previous, [recommendation(1)], { friend: library(11, [3]) })).toBe(0);
});
