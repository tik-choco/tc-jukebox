export const MAX_LIBRARY_TOMBSTONES = 20_000;
export const LIBRARY_TOMBSTONE_TTL = 90 * 24 * 60 * 60 * 1000;

/** Keep a deletion boundary when individual tombstones expire or exceed the snapshot limit. */
export function pruneLibraryTombstones(
  deleted: Record<string, number>, prunedBefore = 0, now = Date.now(),
): { deleted: Record<string, number>; prunedBefore: number } {
  const cutoff = now - LIBRARY_TOMBSTONE_TTL;
  const entries = Object.entries(deleted);
  const retained: [string, number][] = [];
  let boundary = prunedBefore;
  for (const [key, time] of entries) {
    if (time < cutoff) boundary = Math.max(boundary, cutoff);
    else retained.push([key, time]);
  }
  if (retained.length <= MAX_LIBRARY_TOMBSTONES) {
    return { deleted: retained.length === entries.length ? deleted : Object.fromEntries(retained), prunedBefore: boundary };
  }
  retained.sort(([leftKey, leftTime], [rightKey, rightTime]) => leftTime - rightTime
    || (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0));
  const excess = retained.length - MAX_LIBRARY_TOMBSTONES;
  boundary = Math.max(boundary, Math.min(Number.MAX_SAFE_INTEGER, retained[excess - 1][1] + 1));
  return { deleted: Object.fromEntries(retained.slice(excess)), prunedBefore: boundary };
}
