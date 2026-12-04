import type { Recommendation } from "../core/types";
import type { FriendState } from "../shared/friends";

import type { HomeVisit } from "../shared/storage";

export function countNewHomeTracks(
  previous: HomeVisit | undefined,
  recommendations: readonly Recommendation[],
  libraries: FriendState["libraries"],
): number {
  if (!previous) return 0;

  const seenRecommendations = new Set(previous.seenRecommendationIds);
  const newTracks = new Set(recommendations.map(({ track }) => track.id)
    .filter(id => !seenRecommendations.has(id)));

  // A library revision timestamps the whole snapshot, including unchanged tracks.
  const seenFriendTracks = new Set(previous.friendTrackIds);
  for (const { receivedAt, tracks } of Object.values(libraries)) {
    if (receivedAt <= previous.lastSeenAt) continue;
    for (const { track } of tracks) {
      if (!seenFriendTracks.has(track.id)) newTracks.add(track.id);
    }
  }
  return newTracks.size;
}
