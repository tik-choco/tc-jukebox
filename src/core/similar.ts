import { cosine, trackVector } from "./features";
import { trackKeys } from "./recommender";
import type { LibraryEntry, Recommendation, Track } from "./types";

export interface SimilarTrack {
  track: Track;
  score: number;
  source: "library" | "recommendations";
}

/** Rank stored candidates by existing content features, without fetching metadata. */
export function similarTracks(
  reference: Track,
  library: readonly LibraryEntry[],
  recommendations: readonly Recommendation[],
  limit = 30,
): SimilarTrack[] {
  if (!Number.isFinite(limit) || limit <= 0) return [];
  const candidates = [
    ...library.map(entry => ({ track: entry.track, source: "library" as const })),
    ...recommendations.map(item => ({ track: item.track, source: "recommendations" as const })),
  ].sort((a, b) => compareIds(a.track.id, b.track.id) || compareIds(a.source, b.source));
  const tracks = [reference, ...candidates.map(item => item.track)];
  const parents = tracks.map((_, index) => index);
  const root = (index: number): number => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  };
  const keys = new Map<string, number>();
  tracks.forEach((track, index) => {
    for (const key of trackKeys(track)) {
      const previous = keys.get(key);
      if (previous !== undefined) parents[root(index)] = root(previous);
      keys.set(key, index);
    }
  });
  const seen = new Set([root(0)]);
  const vector = trackVector(reference);
  const results: SimilarTrack[] = [];
  candidates.forEach((candidate, index) => {
    const group = root(index + 1);
    if (seen.has(group)) return;
    seen.add(group);
    const score = Math.max(0, Math.min(1, cosine(vector, trackVector(candidate.track))));
    if (score > 0) results.push({ ...candidate, score });
  });
  return results.sort((a, b) => b.score - a.score || compareIds(a.track.id, b.track.id)).slice(0, Math.floor(limit));
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
