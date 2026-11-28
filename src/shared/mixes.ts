import type { Track } from "../core/types";

export const MIX_COUNTS = [20, 30, 50] as const;
export type MixCount = typeof MIX_COUNTS[number];

export interface Mix {
  id: string;
  name: string;
  description?: string;
  members: string[];
  trackKeys: string[];
  createdAt: number;
  ai: boolean;
}

export type MixTrackSnapshots = Record<string, { count: MixCount; tracks: Record<string, Track> }>;

export function hasRemovedMixMembers(mix: Mix, friends: readonly { did: string }[]): boolean {
  return mix.members.some(member => member !== "self" && !friends.some(friend => friend.did === member));
}
