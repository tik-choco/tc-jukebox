import { describe, expect, it } from "vitest";
import { buildMixCandidates, selectMixTracks } from "../src/shared/mix-selection";
import { buildMixPrompt, parseMixResponse } from "../src/shared/mix-selection-ai";
import type { MixMember } from "../src/shared/mix-selection";

const members: MixMember[] = ["self", "dummy-friend"].map((id, index) => ({
  id, name: `Listener ${index}`, library: [{
    track: { id: `dummy-song-${index}`, title: `Song ${index}`, artist: `Artist ${index}`, tags: ["rock"], artwork: "https://example.invalid/art" },
    liked: true, plays: 2,
  }],
}));
const candidates = buildMixCandidates(members);
const response = (order: unknown, title = "Mix") => JSON.stringify({ title, description: "Together", order });

describe("friend mix AI validation", () => {
  it("sends canonical member and candidate tags while preserving unknown labels", () => {
    const tags = ["lofi", "lo-fi", "rnb", "R&B/Soul", "Custom/Mood"];
    const listeners = [{ ...members[0], library: [{ ...members[0].library[0],
      track: { ...members[0].library[0].track, tags: [...tags] } }] }];
    const prompt = buildMixPrompt(buildMixCandidates(listeners), listeners, 1);
    const payload = JSON.parse(prompt.slice(prompt.indexOf('{"count"')));
    expect(payload.members[0][1]).toEqual(["Custom/Mood", "lo-fi", "r&b", "soul"]);
    expect(payload.candidates[0][3]).toEqual(["lo-fi", "r&b", "soul", "Custom/Mood"]);
    expect(listeners[0].library[0].track.tags).toEqual(tags);
  });
  it.each([20, 30, 50])("repairs a full AI proposal of %i songs from one owner and artist", count => {
    const listeners = ["self", "dummy-friend-a", "dummy-friend-b"].map((id, owner) => ({
      id, name: `Listener ${owner}`, library: Array.from({ length: count }, (_, index) => ({
        track: { id: `dummy-${owner}-${index}`, title: `Song ${owner} ${index}`,
          artist: owner === 0 ? "Repeated artist" : `Artist ${owner} ${index}`, tags: ["rock"] },
        liked: true, plays: 2,
      })),
    }));
    const pool = buildMixCandidates(listeners);
    const numbers = pool.flatMap((candidate, index) => candidate.owners.includes("self") ? [index + 1] : []);
    const proposal = parseMixResponse(response(numbers), pool, count)!;
    const result = selectMixTracks(pool, listeners, count, proposal.order);
    expect(result).toHaveLength(count);
    expect(new Set(result.map(candidate => candidate.key)).size).toBe(count);
    for (const listener of listeners) {
      expect(Math.abs(result.filter(candidate => candidate.contributor === listener.id).length - count / 3)).toBeLessThanOrEqual(2);
    }
    expect(result.every((candidate, index) => !index || candidate.track.artist !== result[index - 1].track.artist)).toBe(true);
    expect(result.every(candidate => candidate.owners.includes(candidate.contributor!))).toBe(true);
  });

  it("preserves a full AI proposal that already satisfies contribution and artist constraints", () => {
    const listeners = members.map((member, owner) => ({ ...member,
      library: Array.from({ length: 20 }, (_, index) => ({ ...member.library[0],
        track: { ...member.library[0].track, id: `dummy-${owner}-${index}`, title: `Song ${owner} ${index}`, artist: `Artist ${owner} ${index}` },
      })),
    }));
    const pool = buildMixCandidates(listeners);
    const proposal = [...pool.filter(candidate => candidate.owners.includes("self")).slice(0, 12),
      ...pool.filter(candidate => candidate.owners.includes("dummy-friend")).slice(0, 8)].reverse();
    expect(selectMixTracks(pool, listeners, 20, proposal).map(candidate => candidate.key))
      .toEqual(proposal.map(candidate => candidate.key));
  });

  it("reorders adjacent artists in a full balanced AI proposal", () => {
    const listeners = members.map((member, owner) => ({ ...member,
      library: Array.from({ length: 4 }, (_, index) => ({ ...member.library[0],
        track: { ...member.library[0].track, id: `dummy-${owner}-${index}`, title: `Song ${owner} ${index}`, artist: `Artist ${index % 2}` },
      })),
    }));
    const pool = buildMixCandidates(listeners);
    const proposal = [...pool].sort((a, b) => a.track.artist.localeCompare(b.track.artist));
    const result = selectMixTracks(pool, listeners, 8, proposal);
    expect(new Set(result.map(candidate => candidate.key))).toEqual(new Set(proposal.map(candidate => candidate.key)));
    expect(result.every((candidate, index) => !index || candidate.track.artist !== result[index - 1].track.artist)).toBe(true);
  });

  it("retains available music when AI constraints are impossible for sparse libraries", () => {
    const listeners = members.map((member, owner) => ({ ...member,
      library: Array.from({ length: owner ? 1 : 20 }, (_, index) => ({ ...member.library[0],
        track: { ...member.library[0].track, id: `dummy-${owner}-${index}`, title: `Song ${owner} ${index}`, artist: "Only artist" },
      })),
    }));
    const pool = buildMixCandidates(listeners);
    const proposal = pool.filter(candidate => candidate.owners.includes("self"));
    const result = selectMixTracks(pool, listeners, 20, proposal);
    expect(result).toEqual(selectMixTracks(pool, listeners, 20));
    expect(result).toHaveLength(20);
  });

  it("shifts contribution within tolerance when artist variety requires replacing a seeded song", () => {
    const listeners = members.map((member, owner) => ({ ...member,
      library: Array.from({ length: 20 }, (_, index) => ({ ...member.library[0],
        track: { ...member.library[0].track, id: `dummy-${owner}-${index}`, title: `Song ${owner} ${index}`,
          artist: owner ? `Artist ${index}` : "Repeated artist" },
      })),
    }));
    const pool = buildMixCandidates(listeners);
    const proposal = [...pool.filter(candidate => candidate.owners.includes("self")).slice(0, 12),
      ...pool.filter(candidate => candidate.owners.includes("dummy-friend")).slice(0, 8)];
    const result = selectMixTracks(pool, listeners, 20, proposal);
    expect(result).toHaveLength(20);
    expect(result.every((candidate, index) => !index || candidate.track.artist !== result[index - 1].track.artist)).toBe(true);
    for (const listener of listeners) {
      expect(Math.abs(result.filter(candidate => candidate.contributor === listener.id).length - 10)).toBeLessThanOrEqual(2);
    }
  });

  it("accepts unique in-range candidate numbers and short valid partial orders", () => {
    expect(parseMixResponse(response([2, 1]), candidates, 2)?.order).toEqual([candidates[1], candidates[0]]);
    expect(parseMixResponse(response([1]), candidates, 2)?.order).toHaveLength(1);
    expect(parseMixResponse(response([]), candidates, 2)?.order).toHaveLength(0);
  });

  it.each([[0], [3], [-1], [1.5], ["1"], [1, 1], [1, 2, 1]])("rejects invalid order %j", (...order) => {
    expect(parseMixResponse(response(order), candidates, 2)).toBeUndefined();
  });

  it.each(["broken", "null", "[]", "```json\n{}\n```", '{"title":"a","order":[1]}'])("falls back for malformed response", raw => {
    expect(parseMixResponse(raw, candidates, 2)).toBeUndefined();
  });

  it("strips controls and limits title and description by characters", () => {
    const result = parseMixResponse(JSON.stringify({ title: "\u0000" + "🎵".repeat(80), description: "\n" + "d".repeat(200), order: [1] }), candidates, 2)!;
    expect(Array.from(result.title)).toHaveLength(40);
    expect(result.description).toHaveLength(120);
    expect(result.title).not.toContain("\u0000");
    expect(result.description).not.toContain("\n");
  });

  it("serializes only approved music metadata and display names", () => {
    const prompt = buildMixPrompt(candidates, members, 2);
    expect(prompt).toContain("Listener 0");
    expect(prompt).toContain("Song 0");
    expect(prompt).toContain("rock");
    expect(prompt).not.toContain("dummy-friend");
    expect(prompt).not.toContain("dummy-song");
    expect(prompt).not.toContain("https://");
    expect(prompt).not.toContain("plays");
    expect(prompt).not.toContain("likedBy");
  });

  it("redacts explicit DIDs inside music fields and strips Unicode format controls", () => {
    const embedded = members.map(member => ({ ...member, name: "Listener did:example:dummy", library: member.library.map(entry => ({
      ...entry, track: { ...entry.track, title: "Song did:example:dummy", artist: "Artist did:example:dummy", tags: ["did:example:dummy", "rock"] },
    })) }));
    const prompt = buildMixPrompt(buildMixCandidates(embedded), embedded, 2);
    expect(prompt).not.toContain("did:");
    expect(prompt).toContain("[redacted]");
    const result = parseMixResponse(JSON.stringify({ title: "\u202eMix\u2066 did:example:dummy", description: "\u200bTogether\u202c", order: [1] }), candidates, 2)!;
    expect(result.title).toBe("Mix [redacted]");
    expect(result.description).toBe("Together");
  });

  it.each(["曲", "🎵", '"\\'])("keeps 200 candidates and every owner inside room budgets with %s", text => {
    const largeMembers = Array.from({ length: 51 }, (_, index) => ({ ...members[0], id: `dummy-member-${index}`, name: text.repeat(40) }));
    const largeCandidates = Array.from({ length: 200 }, (_, index) => ({
      ...candidates[0], key: `dummy-song-${index}`,
      track: { ...candidates[0].track, title: text.repeat(500), artist: text.repeat(500), tags: Array.from({ length: 24 }, () => text.repeat(40)) },
      owners: largeMembers.map(member => member.id),
    }));
    const prompt = buildMixPrompt(largeCandidates, largeMembers, 50);
    expect(prompt.length).toBeLessThan(40_000);
    expect(new TextEncoder().encode(JSON.stringify(prompt)).length).toBeLessThan(54_000);
    const payload = JSON.parse(prompt.slice(prompt.indexOf('{"count"')));
    expect(payload.candidates).toHaveLength(200);
    expect(payload.candidates[199][0]).toBe(200);
    expect(payload.candidates[199][4]).toHaveLength(51);
    expect(payload.members).toHaveLength(51);
  });
});
