import { entryRating, tasteProfile } from "../core/features";
import { sanitizeTrack, toWireTrack } from "../core/protocol";
import { peerSimilarities, recommend, trackKeys } from "../core/recommender";
import type { LibraryEntry, PeerState, Recommendation } from "../core/types";
import { MAX_FRIEND_TRACKS } from "../shared/friends";
import type { FriendState, FriendTrack } from "../shared/friends";

export function friendShare(library: readonly LibraryEntry[]): FriendTrack[] {
  const tracks: FriendTrack[] = [];
  for (const entry of [...library].sort((a, b) => Number(b.liked) - Number(a.liked) || b.plays - a.plays)) {
    if (entry.disliked || entry.friendHidden || entry.track.id.startsWith("ai:") || entry.track.localAudioId) continue;
    const track = sanitizeTrack(toWireTrack(entry.track));
    if (!track) continue;
    const plays = Number.isSafeInteger(entry.plays) ? Math.max(0, entry.plays) : 0;
    tracks.push({ track, liked: entry.liked === true, plays });
    if (tracks.length === MAX_FRIEND_TRACKS) break;
  }
  return tracks;
}

export function recommendationsWithFriends(
  library: readonly LibraryEntry[], publicPeers: readonly PeerState[], state: FriendState,
): Recommendation[] {
  const friends: PeerState[] = [];
  for (const friend of state.friends) {
    const cache = state.libraries[friend.did];
    if (!cache?.tracks.length) continue;
    const entries: LibraryEntry[] = cache.tracks.map(track => ({
      ...track, disliked: false, skips: 0, shared: true, addedAt: friend.addedAt,
    }));
    friends.push({
      id: friend.did, name: friend.name, profile: tasteProfile(entries),
      tracks: entries.map(entry => ({ track: entry.track, rating: entryRating(entry) })),
      lastSeen: cache.receivedAt, nearby: false,
    });
  }
  if (!friends.length) return recommend(library, publicPeers);

  const friendSet = new Set(friends);
  const peers = [...publicPeers, ...friends];
  const similarities = peerSimilarities(library, peers).map(item => friendSet.has(item.peer)
    ? { ...item, sim: item.sim * 1.2 } : item);
  type FriendLike = { name: string; sim: number };
  const likes = new Map<string, FriendLike>();
  for (const { peer, sim } of similarities) {
    if (sim <= 0 || !friendSet.has(peer)) continue;
    for (const { track, rating } of peer.tracks) {
      if (rating !== 1) continue;
      for (const key of trackKeys(track)) {
        if ((likes.get(key)?.sim ?? 0) < sim) likes.set(key, { name: peer.name, sim });
      }
    }
  }
  return recommend(library, peers, { similarities }).map(item => {
    const source = trackKeys(item.track).map(key => likes.get(key))
      .reduce<FriendLike | undefined>((best, match) =>
        match && match.sim > (best?.sim ?? 0) ? match : best, undefined);
    return source ? { ...item, reasons: [`フレンドの ${source.name} さんがいいね`, ...item.reasons] } : item;
  });
}
