import { cosine, trackVector } from "./features";
import { trackGroupRoots } from "./track-groups";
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
  const roots = trackGroupRoots(tracks);
  const seen = new Set([roots[0]]);
  const vector = trackVector(reference);
  const results: SimilarTrack[] = [];
  candidates.forEach((candidate, index) => {
    const group = roots[index + 1];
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
