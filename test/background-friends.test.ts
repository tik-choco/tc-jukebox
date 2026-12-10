import { createDidIdentity } from "@tik-choco/mistseed/identity";
import { expect, it } from "vitest";
import { friendShare } from "../src/background/friends";
import { recommendationsWithFriends } from "../src/shared/friend-recommendations";
import { tasteProfile } from "../src/core/features";
import type { LibraryEntry, PeerState, Track } from "../src/core/types";
import { emptyFriendState, MAX_FRIEND_TRACKS } from "../src/shared/friends";

function track(index: number): Track {
  const youtubeId = `dummy${String(index).padStart(6, "0")}`;
  return { id: `yt:${youtubeId}`, youtubeId, title: `曲 ${index}`, artist: "テスト", tags: ["rock"] };
}

function entry(index: number, overrides: Partial<LibraryEntry> = {}): LibraryEntry {
  return { track: track(index), liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 0, ...overrides };
}

it("keeps GLOBAL sharing separate, excludes hidden/disliked/invalid tracks, and prioritizes likes at the 500-track cap", () => {
  const liked = entry(1000, { liked: true, plays: 3, lastPlayedAt: 10, source: "fixture" });
  const invalid = entry(1001, { liked: true, track: { ...track(1001), youtubeId: undefined } });
  const result = friendShare([
    entry(1002, { disliked: true, shared: true }), entry(1003, { friendHidden: true, shared: true }), invalid,
    ...Array.from({ length: MAX_FRIEND_TRACKS }, (_, index) => entry(index)), liked,
  ]);
  expect(result).toHaveLength(MAX_FRIEND_TRACKS);
  expect(result[0]).toEqual({ track: liked.track, liked: true, plays: 3 });
  expect(result.some(item => item.track.title === "曲 1001" || item.track.title === "曲 1002" || item.track.title === "曲 1003")).toBe(false);
});

it("passes exactly 1.2x friend similarity to collaborative filtering and names the offline friend's like", async () => {
  const { did } = await createDidIdentity();
  const state = emptyFriendState();
  const liked = entry(1, { liked: true });
  const anonymous: PeerState = {
    id: "test-peer", name: "匿名", nearby: false, lastSeen: 0,
    profile: tasteProfile([liked]), tracks: [{ track: track(2), rating: 1 }],
  };
  state.friends.push({ did, name: "テスト友人", addedAt: 0, online: false });
  state.libraries[did] = { rev: 1, receivedAt: 1, tracks: [{ track: liked.track, liked: true, plays: 0 }] };

  const [friend, ordinary] = recommendationsWithFriends([], [anonymous], state);
  expect(friend.track).toEqual(liked.track);
  expect(friend.score).toBeCloseTo(0.65 * 0.6 / 1.6);
  expect(friend.reasons[0]).toEqual({ type: "friend-liked", name: "テスト友人" });
  expect(ordinary.score).toBeCloseTo(0.65 * 0.5 / 1.5);
  expect(ordinary.reasons.some(reason => typeof reason !== "string" && reason.type === "friend-liked" && reason.name.includes("テスト友人"))).toBe(false);
});
