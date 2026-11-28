import { describe, expect, it } from "vitest";
import { distance3, trackPosition } from "../src/core/features";
import { buildMixCandidates, mixTopTags, orderMixTracks, selectMixTracks } from "../src/shared/mix-selection";
import type { MixCandidate, MixMember } from "../src/shared/mix-selection";
import type { Track } from "../src/core/types";

const track = (id: string, artist = `Artist ${id}`, tags = ["rock"]): Track => ({ id, title: `Song ${id}`, artist, tags });
const member = (id: string, tracks: Track[]): MixMember => ({
  id, name: `Listener ${id}`, library: tracks.map(track => ({ track, liked: true, plays: 2 })),
});
const candidate = (id: string, artist: string, tags: string[]): MixCandidate => ({
  key: id, track: track(id, artist, tags), owners: ["self"], likedBy: [], plays: 0,
});

describe("friend mix candidates", () => {
  it("combines alias votes under canonical top tags", () => {
    const listener = member("dummy-listener", [track("dummy-a", "A", ["lofi"]),
      track("dummy-b", "B", ["lo-fi"]), track("dummy-c", "C", ["jazz"])]);
    expect(mixTopTags(listener)).toEqual(["lo-fi", "jazz"]);
    expect(listener.library[0].track.tags).toEqual(["lofi"]);
  });
  it("counts synonymous tags once per track and preserves unknown tag spelling", () => {
    const listener = member("dummy-listener", [track("dummy-a", "A", ["lofi", "lo-fi"]),
      track("dummy-b", "B", ["jazz"]), track("dummy-c", "C", ["Custom Mood", "constructor"])]);
    expect(mixTopTags(listener)).toEqual(["constructor", "Custom Mood", "jazz", "lo-fi"]);
  });
  it("counts compound components and separate synonyms in the same buckets", () => {
    const listener = member("dummy-listener", [track("dummy-a", "A", ["R&B/Soul", "rnb"]),
      track("dummy-b", "B", ["soul", "Custom/Mood"])]);
    expect(mixTopTags(listener)).toEqual(["soul", "Custom/Mood", "r&b"]);
  });
  it("merges transitive cross-service aliases and preserves ownership, likes and tags", () => {
    const first = { ...track("dummy-a"), youtubeId: "dummy-video" };
    const bridge = { ...track("dummy-b", "Other", ["pop"]), youtubeId: "dummy-video", spotifyId: "dummy-song" };
    const third = { ...track("dummy-c", "Third", ["jazz"]), spotifyId: "dummy-song" };
    const members = [member("self", [first]), member("friend-a", [third]), member("friend-b", [bridge])];
    members[1].library[0].liked = false;
    const result = buildMixCandidates(members);
    expect(result).toHaveLength(1);
    expect(result[0].owners.sort()).toEqual(["friend-a", "friend-b", "self"]);
    expect(result[0].likedBy.sort()).toEqual(["friend-b", "self"]);
    expect(result[0].track.tags.sort()).toEqual(["jazz", "pop", "rock"]);
    expect(result[0].plays).toBe(6);
  });

  it("excludes disliked entries and respects legacy local aliases", () => {
    const mine = member("self", [track("first"), track("blocked")]);
    mine.library[0].aliasKeys = ["old-name"];
    mine.library[1].disliked = true;
    const other = member("friend-a", [track("old-name", "Renamed")]);
    expect(buildMixCandidates([mine, other])).toHaveLength(1);
  });

  it("excludes hidden entries and their metadata from candidates and top tags", () => {
    const hidden = track("dummy-hidden", "Private Artist", ["private-tag"]);
    const mine = member("self", [hidden, track("dummy-visible", "Visible Artist", ["visible-tag"])]);
    Object.assign(mine.library[0], { friendHidden: true });
    const other = member("friend-a", [{ ...hidden, artist: "Public Artist", tags: ["public-tag"] }]);
    const result = buildMixCandidates([mine, other]);
    const shared = result.find(candidate => candidate.key === hidden.id)!;
    expect(shared.owners).toEqual(["friend-a"]);
    expect(shared.track.artist).toBe("Public Artist");
    expect(shared.track.tags).toEqual(["public-tag"]);
    expect(mixTopTags(mine)).toEqual(["visible-tag"]);
    expect(buildMixCandidates([mine]).map(candidate => candidate.key)).toEqual(["dummy-visible"]);
  });

  it.each([false, true])("bans self dislikes across direct, legacy and transitive friend aliases (reverse %s)", reverse => {
    const blocked = { ...track("dummy-blocked"), youtubeId: "dummy-video" };
    const mine = member("self", [blocked, track("dummy-allowed")]);
    Object.assign(mine.library[0], { disliked: true, aliasKeys: ["dummy-legacy"] });
    const direct = { ...track("dummy-direct", "Other Artist"), youtubeId: "dummy-video" };
    const bridge = { ...track("dummy-legacy", "Bridge Artist"), spotifyId: "dummy-spotify" };
    const transitive = { ...track("dummy-transitive", "Third Artist"), spotifyId: "dummy-spotify" };
    const sameTitle = { ...blocked, id: "dummy-title-copy", youtubeId: undefined };
    const members = [mine, member("friend-a", [direct, transitive]), member("friend-b", [bridge, sameTitle])];
    if (reverse) members.reverse();
    expect(buildMixCandidates(members).map(candidate => candidate.key)).toEqual(["dummy-allowed"]);
  });

  it("caps at 200, ranks popular overlapping songs and keeps sparse members", () => {
    const many = Array.from({ length: 250 }, (_, index) => track(`song-${index}`));
    const sparse = track("sparse", "Sparse");
    const members = [member("self", many), member("friend-a", [many[249], sparse])];
    members[0].library.forEach(entry => { entry.liked = false; entry.plays = 0; });
    const result = buildMixCandidates(members);
    expect(result).toHaveLength(200);
    expect(result.some(candidate => candidate.key === "sparse")).toBe(true);
    expect(result.some(candidate => candidate.key === "song-249")).toBe(true);
    expect(buildMixCandidates(members, 500)).toHaveLength(200);
  });
});

describe("local friend mix", () => {
  it("leaves preference scores unchanged when the local library gains a hidden track", () => {
    const rock = track("dummy-rock", "Rock Artist", ["rock"]);
    const jazz = track("dummy-jazz", "Jazz Artist", ["jazz"]);
    const mine = member("self", [rock, jazz]);
    mine.library[0].plays = 4;
    const friend = member("friend-a", [track("dummy-friend-track")]);
    const hidden = { track: { ...jazz, id: "dummy-hidden", title: "Private Song" }, liked: true, plays: 10, friendHidden: true };
    const withHidden = { ...mine, library: [...mine.library, hidden] };
    const selected = (self: MixMember) => selectMixTracks(buildMixCandidates([self, friend]), [self, friend], 2);
    expect(selected(mine).find(candidate => candidate.contributor === "self")?.key).toBe(rock.id);
    expect(selected(withHidden)).toEqual(selected(mine));
  });

  it.each([20, 30, 50])("balances three disjoint libraries for %i songs", count => {
    const members = ["self", "friend-a", "friend-b"].map((id, memberIndex) => member(id,
      Array.from({ length: 60 }, (_, index) => track(`${id}-${index}`, `Artist ${index}`, [["rock", "jazz", "pop"][memberIndex]]))));
    const result = selectMixTracks(buildMixCandidates(members), members, count);
    expect(result).toHaveLength(count);
    expect(new Set(result.map(candidate => candidate.key)).size).toBe(count);
    for (const current of members) {
      expect(Math.abs(result.filter(candidate => candidate.contributor === current.id).length - count / 3)).toBeLessThanOrEqual(2);
    }
    expect(result.every((candidate, index) => !index || candidate.track.artist !== result[index - 1].track.artist)).toBe(true);
  });

  it("moves shared song attribution to retain a sparse member's fair contribution", () => {
    const common = Array.from({ length: 10 }, (_, index) => track(`common-${index}`));
    const exclusive = Array.from({ length: 10 }, (_, index) => track(`exclusive-${index}`));
    const members = [member("self", [...common, ...exclusive]), member("friend-a", common)];
    const result = selectMixTracks(buildMixCandidates(members), members, 20);
    expect(result.filter(candidate => candidate.contributor === "friend-a")).toHaveLength(10);
    expect(result.filter(candidate => candidate.contributor === "self")).toHaveLength(10);
  });

  it("retains available tracks when a sparse library makes quotas impossible", () => {
    const members = [member("self", Array.from({ length: 20 }, (_, index) => track(`mine-${index}`))), member("friend-a", [track("other")])];
    expect(selectMixTracks(buildMixCandidates(members), members, 20)).toHaveLength(20);
  });

  it("uses the full fairness tolerance when exact equal quotas are impossible", () => {
    const members = Array.from({ length: 6 }, (_, memberIndex) => member(`dummy-member-${memberIndex}`,
      Array.from({ length: memberIndex < 3 ? 3 : 20 }, (_, index) => track(`song-${memberIndex}-${index}`))));
    const result = selectMixTracks(buildMixCandidates(members), members, 30);
    expect(result).toHaveLength(30);
    expect(members.map(member => result.filter(candidate => candidate.contributor === member.id).length)).toEqual([3, 3, 3, 7, 7, 7]);
  });

  it("counts the AI prefix in ownership and satisfaction and completes across its artist boundary", () => {
    const members = [member("self", [track("a", "A"), track("b", "B"), track("c", "C")]),
      member("friend-a", [track("d", "A"), track("e", "D"), track("f", "E")])];
    const candidates = buildMixCandidates(members);
    const seed = [candidates.find(candidate => candidate.key === "d")!];
    const result = selectMixTracks(candidates, members, 4, seed);
    expect(result).toHaveLength(4);
    expect(result[0].key).toBe("d");
    expect(result[1].track.artist).not.toBe("A");
    expect(result.filter(candidate => candidate.contributor === "friend-a")).toHaveLength(2);
    expect(orderMixTracks(result, seed)).toEqual(result);
  });

  it("replaces overrepresented artists without changing contribution counts", () => {
    const members = ["self", "friend-a", "friend-b"].map(id => {
      const current = member(id, [
        ...Array.from({ length: 20 }, (_, index) => track(`${id}-favorite-${index}`, "Favorite", ["rock"])),
        ...Array.from({ length: 20 }, (_, index) => track(`${id}-variety-${index}`, `Variety ${id} ${index}`, ["jazz"])),
      ]);
      current.library.slice(20).forEach(entry => { entry.liked = false; entry.plays = 0; });
      return current;
    });
    const candidates = buildMixCandidates(members);
    const seed = [candidates.find(candidate => candidate.track.artist === "Favorite")!];
    const result = selectMixTracks(candidates, members, 20, seed);
    expect(result).toHaveLength(20);
    expect(result[0].key).toBe(seed[0].key);
    expect(result.filter(candidate => candidate.track.artist === "Favorite").length).toBeLessThanOrEqual(10);
    expect(result.every((candidate, index) => !index || candidate.track.artist !== result[index - 1].track.artist)).toBe(true);
    for (const current of members) {
      const contributions = result.filter(candidate => candidate.contributor === current.id);
      expect(Math.abs(contributions.length - 20 / 3)).toBeLessThanOrEqual(2);
      expect(contributions.every(candidate => candidate.owners.includes(current.id))).toBe(true);
    }
  });

  it("reassigns a shared song when only another member has an available artist replacement", () => {
    const favorites = Array.from({ length: 6 }, (_, index) => track(`favorite-${index}`, "Favorite"));
    const shared = track("shared", "Shared", ["jazz"]);
    const variety = track("reserve", "Reserve", ["ambient"]);
    const mine = member("self", [...favorites.slice(0, 3), shared]);
    mine.library[3].liked = false;
    const friend = member("friend-a", [shared, track("a", "A", ["jazz"]), track("b", "B", ["jazz"]), variety]);
    friend.library[3].liked = false;
    const members = [mine, friend, member("friend-b", favorites.slice(3))];
    const result = selectMixTracks(buildMixCandidates(members), members, 9);
    expect(result.find(candidate => candidate.key === shared.id)?.contributor).toBe("self");
    expect(result.find(candidate => candidate.key === variety.id)?.contributor).toBe("friend-a");
    expect(result.every((candidate, index) => !index || candidate.track.artist !== result[index - 1].track.artist)).toBe(true);
  });

  it("avoids artist repeats even when the nearest greedy choice would leave a repeated tail", () => {
    const tracks = [candidate("first", "A", ["rock"]), candidate("second", "B", ["rock"]),
      candidate("third", "C", ["jazz"]), candidate("fourth", "C", ["pop"]), candidate("fifth", "C", ["edm"])];
    const result = orderMixTracks(tracks);
    expect(result.every((candidate, index) => !index || candidate.track.artist !== result[index - 1].track.artist)).toBe(true);
    expect(result).toHaveLength(5);
  });

  it("walks the nearest remaining 3D point when artist constraints allow", () => {
    const tracks = [candidate("start", "A", ["metal"]), candidate("far", "B", ["ambient"]),
      candidate("near", "C", ["hard rock"]), candidate("middle", "D", ["jazz"])];
    const result = orderMixTracks(tracks);
    expect(result[0]).toEqual(tracks[0]);
    for (let index = 1; index < result.length; index++) {
      const previous = trackPosition(result[index - 1].track);
      const actual = distance3(previous, trackPosition(result[index].track));
      for (const remaining of result.slice(index)) expect(actual).toBeLessThanOrEqual(distance3(previous, trackPosition(remaining.track)));
    }
  });
});
