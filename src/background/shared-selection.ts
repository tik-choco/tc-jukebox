import { MAX_SHARED_TRACKS } from "../core/constants";
import { entryRating, entryWeight, trackPosition, trackVector } from "../core/features";
import type { LibraryEntry } from "../core/types";
import { publicMusicLibrary } from "../shared/ai-songs";
import { hasRestrictedSpotifyMetadata } from "../shared/spotify-metadata";

const PLAY_BAND = 3;
const SKIP_BAND = 2;
const CENTROID_STEPS = 200;
const POSITION_ERROR_WEIGHT = 0.25;
const RETENTION_ERROR_MARGIN = 1e-6;
const RETENTION_PRIORITY_MARGIN = 0.25; // One play band adds 0.24 to priority.

/** Small playback changes within these bands leave the representative set unchanged. */
function selectionEntry(entry: LibraryEntry, minimumPlays: number): LibraryEntry {
  return { ...entry, plays: Math.floor(Math.min(entry.plays - minimumPlays, 10) / PLAY_BAND) * PLAY_BAND,
    skips: Math.floor(Math.min(entry.skips, 5) / SKIP_BAND) * SKIP_BAND };
}

function compareId(a: LibraryEntry, b: LibraryEntry): number {
  return a.track.id < b.track.id ? -1 : a.track.id > b.track.id ? 1 : 0;
}

/** Choose a deterministic approximation of the full profile using only permitted tracks. */
export function selectSharedEntries(
  library: readonly LibraryEntry[], previousIds: readonly string[] = [],
): LibraryEntry[] {
  const publicLibrary = publicMusicLibrary(library).filter(entry => !hasRestrictedSpotifyMetadata(entry)).sort(compareId);
  const eligible = publicLibrary.filter(entry => entry.shared && !entry.disliked && entryRating(entry) > 0
    && entry.track.youtubeId);
  if (eligible.length <= MAX_SHARED_TRACKS) return eligible;
  const previous = new Set(previousIds);

  // Anchor the play bands to the library so a uniform count change moves no track between bands.
  const minimumPlays = publicLibrary.reduce((minimum, entry) => Math.min(minimum, entry.plays), Infinity);
  const vectors = new Map(publicLibrary.map(entry => [entry.track.id, trackVector(entry.track)]));
  const positions = new Map(publicLibrary.map(entry => [entry.track.id, trackPosition(entry.track)]));
  const target = vectors.get(eligible[0].track.id)!.map(() => 0);
  const position = [0, 0, 0];
  let positiveWeight = 0;
  for (const entry of publicLibrary) {
    const weight = entryWeight(selectionEntry(entry, minimumPlays));
    const vector = vectors.get(entry.track.id)!;
    for (let i = 0; i < target.length; i++) target[i] += weight * vector[i];
    if (weight > 0) {
      positiveWeight += weight;
      const point = positions.get(entry.track.id)!;
      for (let i = 0; i < 3; i++) position[i] += weight * point[i];
    }
  }
  if (positiveWeight === 0) {
    return eligible.sort((a, b) => Number(previous.has(b.track.id)) - Number(previous.has(a.track.id))
      || b.addedAt - a.addedAt || compareId(a, b)).slice(0, MAX_SHARED_TRACKS).sort(compareId);
  }
  // Quantizing the selection target prevents tiny aggregate changes from cascading through the greedy search.
  for (let i = 0; i < target.length; i++) target[i] = Math.round(target[i] / positiveWeight * CENTROID_STEPS) / CENTROID_STEPS;
  for (let i = 0; i < 3; i++) position[i] = Math.round(position[i] / positiveWeight * CENTROID_STEPS) / CENTROID_STEPS;

  const targetSquared = target.reduce((sum, value) => sum + value * value, 0);
  // Sparse vectors keep the greedy search bounded even for large libraries.
  const candidates = eligible.map(entry => {
    const stable = selectionEntry(entry, minimumPlays);
    const rating = entryRating(stable);
    const weight = entryWeight({ ...stable, liked: rating >= 0.8, disliked: false,
      plays: Math.max(0, Math.round((rating - 0.3) / 0.05)), skips: 0 });
    const vector = vectors.get(entry.track.id)!;
    const sparse = vector.flatMap((value, index) => value ? [{ index, value }] : []);
    const point = positions.get(entry.track.id)!;
    // weight·(vector − target) is never materialized per candidate: |v − t|² = |v|² − 2v·t + |t|² over the sparse axes.
    const vectorDot = sparse.reduce((sum, axis) => sum + axis.value * (axis.value - 2 * target[axis.index]), 0);
    const pointDelta = position.map((value, index) => weight * (point[index] - value));
    return { entry, weight, sparse, pointDelta, retained: previous.has(entry.track.id),
      squared: weight * weight * (vectorDot + targetSquared),
      pointSquared: pointDelta.reduce((sum, value) => sum + value * value, 0),
      priority: entryWeight(stable) };
  }).sort((a, b) => Number(b.entry.liked) - Number(a.entry.liked) || b.priority - a.priority
    || b.entry.addedAt - a.entry.addedAt || compareId(a.entry, b.entry));
  const residual = target.map(() => 0);
  const pointResidual = [0, 0, 0];
  const selected: LibraryEntry[] = [];
  let totalWeight = 0;
  while (selected.length < MAX_SHARED_TRACKS && candidates.length) {
    const squared = residual.reduce((sum, value) => sum + value * value, 0);
    const pointSquared = pointResidual.reduce((sum, value) => sum + value * value, 0);
    const targetDot = residual.reduce((sum, value, index) => sum + value * target[index], 0);
    let bestIndex = 0;
    let bestError = Infinity;
    let retainedIndex = -1;
    let retainedError = Infinity;
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index];
      if (candidate.weight === 0) continue;
      const dot = candidate.weight * (candidate.sparse.reduce((sum, axis) => sum + residual[axis.index] * axis.value, 0) - targetDot);
      const pointDot = pointResidual.reduce((sum, value, axis) => sum + value * candidate.pointDelta[axis], 0);
      const error = (squared + 2 * dot + candidate.squared
        + POSITION_ERROR_WEIGHT * (pointSquared + 2 * pointDot + candidate.pointSquared)) / (totalWeight + candidate.weight) ** 2;
      if (error < bestError - 1e-12) { bestError = error; bestIndex = index; }
      if (candidate.retained && error < retainedError - 1e-12) {
        retainedError = error;
        retainedIndex = index;
      }
    }
    const best = candidates[bestIndex];
    const retained = candidates[retainedIndex];
    if (retained && !best.retained && retainedError <= bestError + RETENTION_ERROR_MARGIN
      && Number(retained.entry.liked) >= Number(best.entry.liked)
      && retained.priority >= best.priority - RETENTION_PRIORITY_MARGIN) bestIndex = retainedIndex;
    const [candidate] = candidates.splice(bestIndex, 1);
    selected.push(candidate.entry);
    totalWeight += candidate.weight;
    for (let i = 0; i < residual.length; i++) residual[i] -= candidate.weight * target[i];
    for (const axis of candidate.sparse) residual[axis.index] += candidate.weight * axis.value;
    for (let i = 0; i < 3; i++) pointResidual[i] += candidate.pointDelta[i];
  }
  // Selection order carries no information. Stable ID order also stabilizes the digest.
  return selected.sort(compareId);
}
