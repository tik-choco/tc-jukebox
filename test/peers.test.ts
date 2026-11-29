import { expect, it } from "vitest";
import { expirePeers } from "../src/background/peers";
import { MAX_STORED_PEERS, PEER_TTL_MS } from "../src/core/constants";
import { tasteProfile } from "../src/core/features";
import type { PeerState } from "../src/core/types";

it("keeps cached lists for seven days from last contact", () => {
  const now = PEER_TTL_MS * 2;
  const peer = (id: string, lastSeen: number): PeerState => ({
    id, lastSeen, name: id, profile: tasteProfile([]), tracks: [], nearby: false,
  });
  const recent = peer("recent", now - PEER_TTL_MS + 1);
  const peers = { recent, expired: peer("expired", now - PEER_TTL_MS), invalid: peer("invalid", NaN) };
  expect(expirePeers(peers, now)).toEqual({ recent });
  expect(peers.expired.lastSeen).toBe(now - PEER_TTL_MS);
});

it("retains the newest 100 peers and resolves equal lastSeen by ID independent of insertion order", () => {
  const now = PEER_TTL_MS * 2;
  const entries = Array.from({ length: MAX_STORED_PEERS + 1 }, (_, index): [string, PeerState] => {
    const id = `dummy-peer-${index.toString().padStart(3, "0")}`;
    return [id, { id, lastSeen: now, name: id, profile: tasteProfile([]), tracks: [], nearby: false }];
  });
  const forward = expirePeers(Object.fromEntries(entries), now);
  const reverse = expirePeers(Object.fromEntries([...entries].reverse()), now);
  expect(Object.keys(forward)).toHaveLength(MAX_STORED_PEERS);
  expect(forward).not.toHaveProperty("dummy-peer-100");
  expect(Object.keys(reverse)).toEqual(Object.keys(forward));
  expect(reverse).toEqual(forward);
});
