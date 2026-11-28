import type { Track } from "../core/types";
import { PLAYLIST_TOMBSTONE_TTL } from "./playlists";

export const MIX_COUNTS = [20, 30, 50] as const;
export type MixCount = typeof MIX_COUNTS[number];

export interface Mix {
  id: string;
  name: string;
  description?: string;
  members: string[];
  trackKeys: string[];
  createdAt: number;
  updatedAt?: number;
  ai: boolean;
  snapshot?: MixTrackSnapshots[string];
}

export type MixTrackSnapshots = Record<string, { count: MixCount; tracks: Record<string, Track> }>;

export interface MixStore {
  items: Record<string, Mix>;
  deleted: Record<string, number>;
  prunedBefore: number;
}

export function migrateMixStore(mixes: readonly Mix[] = [], tracks: MixTrackSnapshots = {}): MixStore {
  return {
    items: Object.fromEntries(mixes.map(mix => [mix.id, {
      ...mix, updatedAt: mix.updatedAt ?? mix.createdAt,
      ...(tracks[mix.id] ? { snapshot: tracks[mix.id] } : {}),
    }])),
    deleted: {}, prunedBefore: 0,
  };
}

export function mixStoreViews(store: MixStore): { mixes: Mix[]; mixTracks: MixTrackSnapshots } {
  const mixes = Object.values(store.items);
  return { mixes, mixTracks: Object.fromEntries(mixes.flatMap(mix => mix.snapshot ? [[mix.id, mix.snapshot]] : [])) };
}

export function pruneMixTombstones(store: MixStore, now = Date.now()): MixStore {
  const cutoff = now - PLAYLIST_TOMBSTONE_TTL;
  const deleted = Object.entries(store.deleted).filter(([, time]) => time > cutoff);
  if (deleted.length === Object.keys(store.deleted).length) return store;
  return { ...store, deleted: Object.fromEntries(deleted), prunedBefore: Math.max(store.prunedBefore, cutoff + 1) };
}

export function hasRemovedMixMembers(mix: Mix, friends: readonly { did: string }[]): boolean {
  return mix.members.some(member => member !== "self" && !friends.some(friend => friend.did === member));
}
