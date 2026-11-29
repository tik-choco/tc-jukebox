import { describe, expect, it, vi } from "vitest";
import { MAX_SHARED_TRACKS, WORLD_SCALE } from "../src/core/constants";
import { cosine, tasteProfile } from "../src/core/features";
import { peerSimilarities } from "../src/core/recommender";
import { TAG_VOCABULARY } from "../src/core/tag-vocabulary-data";
import type { LibraryEntry, PeerState, TasteProfile } from "../src/core/types";
import { ProtocolHost } from "../src/offscreen/protocol";

function library(offset: number): LibraryEntry[] {
  return Array.from({ length: MAX_SHARED_TRACKS }, (_, index) => ({
    track: {
      id: `sp:rounding-${offset}-${index}`, spotifyId: `rounding${offset}${index}`,
      title: `Evening Session ${index}`, artist: `Artist ${(index + offset) % 43}`,
      tags: [
        TAG_VOCABULARY[(index * 7 + offset) % TAG_VOCABULARY.length].name,
        TAG_VOCABULARY[(index * 11 + offset + 19) % TAG_VOCABULARY.length].name,
        ["chill", "energetic", "melancholic", "uplifting", "instrumental"][index % 5],
      ],
    },
    liked: index % 3 === 0, disliked: index % 29 === 0,
    plays: index % 15, skips: index % 7, addedAt: index, shared: true,
  }));
}

function sendProfile(profile: TasteProfile): TasteProfile {
  const send = vi.fn();
  const host = new ProtocolHost({ sendMessage: send, updatePosition: vi.fn() }, vi.fn());
  host.publish({ target: "offscreen", type: "publish", nodeId: "local", global: "share", rev: 1, profile, tracks: [] });
  return JSON.parse(send.mock.calls[0][1]).profile;
}

describe("hello profile rounding", () => {
  it("rounds vector elements only when constructing hello and preserves the local profile and position", () => {
    const profile = tasteProfile(library(0));
    const original = structuredClone(profile);
    const send = vi.fn();
    const position = vi.fn();
    const host = new ProtocolHost({ sendMessage: send, updatePosition: position }, vi.fn());
    host.publish({ target: "offscreen", type: "publish", nodeId: "local", global: "share", rev: 1, profile, tracks: [] });
    host.hello("peer");
    for (const [, payload] of send.mock.calls) {
      const wire = JSON.parse(payload);
      expect(wire.profile.vector).toEqual(original.vector.map(value => Number(value.toFixed(4))));
      expect(wire.profile.position).toEqual(original.position);
    }
    expect(profile).toEqual(original);
    expect(profile.vector.some(value => value !== Number(value.toFixed(4)))).toBe(true);
    expect(position).toHaveBeenCalledWith(...original.position.map(value => value * WORLD_SCALE));
  });

  it("keeps diverse 150-track profiles within 1e-6 cosine error and peer similarities within 1e-4", () => {
    const mine = library(3);
    const peers: PeerState[] = [0, 7, 29, 61, 103].map((offset, index) => {
      const entries = library(offset);
      return {
        id: `peer-${index}`, name: `Peer ${index}`, profile: tasteProfile(entries),
        tracks: entries.map(entry => ({ track: entry.track, rating: entry.liked ? 1 : 0.5 })),
        lastSeen: 0, nearby: index % 2 === 0,
      };
    });
    const rounded = peers.map(peer => ({ ...peer, profile: sendProfile(peer.profile) }));
    for (let index = 0; index < peers.length; index++) {
      expect(cosine(peers[index].profile.vector, rounded[index].profile.vector)).toBeGreaterThanOrEqual(1 - 1e-6);
    }
    const preciseSimilarities = peerSimilarities(mine, peers);
    const roundedSimilarities = peerSimilarities(mine, rounded);
    for (let index = 0; index < peers.length; index++) {
      expect(Math.abs(preciseSimilarities[index].sim - roundedSimilarities[index].sim)).toBeLessThanOrEqual(1e-4);
    }
  });
});
