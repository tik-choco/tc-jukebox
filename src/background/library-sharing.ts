import { trackKeys } from "../core/recommender";
import type { Recommendation, Track } from "../core/types";
import type { FriendState } from "../shared/friends";
import type { Settings } from "../shared/storage";

export interface SharingSources {
  settings: Pick<Settings, "shareByDefault">;
  recommendations: readonly Recommendation[];
  friendState?: Pick<FriendState, "friends" | "libraries">;
}

function matches(track: Track, keys: ReadonlySet<string>): boolean {
  return trackKeys(track).some(key => keys.has(key));
}

/** Whether a track came from a current friend's received library or from the received GLOBAL recommendations. */
export function isReceivedTrack(track: Track, sources: Omit<SharingSources, "settings">): boolean {
  if (track.localAudioId !== undefined) return false;
  const keys = new Set(trackKeys(track));
  if (sources.recommendations.some(item => matches(item.track, keys))) return true;
  const state = sources.friendState;
  return !!state && state.friends.some(friend => Object.hasOwn(state.libraries, friend.did)
    && state.libraries[friend.did].tracks.some(item => matches(item.track, keys)));
}

/**
 * The `shared` value for a track newly added to the library by playback or a like.
 * shareByDefault applies only to tracks the listener added themselves: tracks received from
 * friends or GLOBAL recommendations, and AI tracks, are never shared by default.
 */
export function defaultShared(track: Track, sources: SharingSources): boolean {
  return track.localAudioId === undefined && sources.settings.shareByDefault && !isReceivedTrack(track, sources);
}
