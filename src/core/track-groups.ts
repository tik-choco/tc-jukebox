import { trackKeys } from "./recommender";
import type { Track } from "./types";

/**
 * Group items whose key lists share any value (transitively, via union-find).
 * Returns, for each input index, the index of its group's representative root.
 * Works for any number of candidate sources: callers just concatenate them.
 */
export function keyGroupRoots(keyLists: readonly (readonly string[])[]): number[] {
  const parents = keyLists.map((_, index) => index);
  const root = (index: number): number => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  };
  const keys = new Map<string, number>();
  keyLists.forEach((list, index) => {
    for (const key of list) {
      const previous = keys.get(key);
      if (previous !== undefined) parents[root(index)] = root(previous);
      keys.set(key, index);
    }
  });
  return keyLists.map((_, index) => root(index));
}

/** `keyGroupRoots` over each track's `trackKeys`. */
export function trackGroupRoots(tracks: readonly Track[]): number[] {
  return keyGroupRoots(tracks.map(track => trackKeys(track)));
}
