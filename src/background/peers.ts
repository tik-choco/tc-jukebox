import { PEER_TTL_MS } from "../core/constants";
import { limitStoredPeers } from "../core/peer-cache";
import type { PeerState } from "../core/types";

export function expirePeers(peers: Record<string, PeerState>, now = Date.now()): Record<string, PeerState> {
  const entries = Object.entries(peers);
  const active = entries.filter(([, peer]) => Number.isFinite(peer.lastSeen) && now - peer.lastSeen < PEER_TTL_MS);
  return limitStoredPeers(active.length === entries.length ? peers : Object.fromEntries(active));
}
