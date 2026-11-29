import { MAX_STORED_PEERS } from "./constants";
import type { PeerState } from "./types";

/** 同時刻なら ID の辞書順で保持するピアを決める。入力の並び順には依存しない。 */
export function limitStoredPeers(peers: Record<string, PeerState>): Record<string, PeerState> {
  const entries = Object.entries(peers);
  const valid = entries.filter(([, peer]) => Number.isFinite(peer.lastSeen));
  if (valid.length === entries.length && valid.length <= MAX_STORED_PEERS) return peers;
  valid.sort(([aId, a], [bId, b]) => b.lastSeen - a.lastSeen || (aId < bId ? -1 : aId > bId ? 1 : 0));
  return Object.fromEntries(valid.slice(0, MAX_STORED_PEERS));
}
