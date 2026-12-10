import { knownTrackPosition } from "../core/features";
import type { MoodPresetId } from "../core/radio";
import type { LibraryEntry, Track, Vec3 } from "../core/types";
import type { MessageKey } from "./localized-message";
import { SMART_TRACK_LIMIT, isSmartAxisField, smartMatches } from "./smart-playlists";
import type { SmartDefinition, SmartRule } from "./smart-playlists";

export type { MoodPresetId };
export interface MoodPreset {
  readonly id: MoodPresetId;
  readonly nameKey: MessageKey;
  readonly definition: Readonly<SmartDefinition>;
}

const preset = (id: MoodPresetId, nameKey: MessageKey, axes: SmartRule[]): MoodPreset => ({ id, nameKey,
  definition: { mode: "and", rules: [...axes, { field: "excludeDisliked", value: true }], sort: "random", limit: 50 } });

/**
 * Fixed mood and activity presets built only from axis ranges, never from tag rules.
 * The ranges were checked against knownTrackPosition of representative dictionary tags (test/mood-presets.test.ts):
 * focus starts at -0.7 so lo-fi, study and piano count, and mellow reaches 0.1 / -0.1 because a track's mixed tags pull its mean toward 0.
 */
export const MOOD_PRESETS: readonly MoodPreset[] = [
  preset("focus", "moodPresetFocus", [{ field: "energyMin", value: -0.7 }, { field: "energyMax", value: 0.2 },
    { field: "moodMin", value: -0.5 }, { field: "moodMax", value: 0.5 }]),
  preset("workout", "moodPresetWorkout", [{ field: "energyMin", value: 0.4 }]),
  preset("chill", "moodPresetChill", [{ field: "energyMax", value: -0.3 }, { field: "moodMin", value: -0.2 }]),
  preset("upbeat", "moodPresetUpbeat", [{ field: "moodMin", value: 0.3 }]),
  preset("mellow", "moodPresetMellow", [{ field: "energyMax", value: 0.1 }, { field: "moodMax", value: -0.1 }]),
  preset("acoustic", "moodPresetAcoustic", [{ field: "soundMax", value: -0.3 }]),
];
export const moodPreset = (id: MoodPresetId): MoodPreset => MOOD_PRESETS.find(item => item.id === id)!;
export const isMoodPresetId = (value: unknown): value is MoodPresetId => MOOD_PRESETS.some(item => item.id === value);

/**
 * Whether a track's dictionary position lies in the preset's axis ranges. Tracks without one never match.
 * Library-only rules (such as excluding disliked tracks) are left out: the radio handles those for every source.
 * Used as the preset radio's candidate filter (shared/radio withRadioFilter).
 */
export function moodPresetAxesMatch(preset: MoodPreset, track: Track): boolean {
  const position = knownTrackPosition(track);
  if (!position) return false;
  const definition = { ...preset.definition, rules: preset.definition.rules.filter(rule => isSmartAxisField(rule.field)) };
  return smartMatches(definition, [{ track, liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 0 }], 0, () => position).length > 0;
}

/** Play source for a preset resolved on the spot; nothing is saved. */
export type MoodPresetSource = `mood:${MoodPresetId}`;
export const moodPresetSource = (id: MoodPresetId): MoodPresetSource => `mood:${id}`;
export function moodPresetFromSource(source: string): MoodPreset | undefined {
  return source.startsWith("mood:") ? MOOD_PRESETS.find(item => item.id === source.slice("mood:".length)) : undefined;
}
/**
 * The tracks a preset plays now: the matching tracks shuffled anew on every play, then cut to the preset's limit.
 * Saved smart playlists keep their stable random order; only playing a preset picks again.
 */
export function resolveMoodPreset(preset: MoodPreset, library: readonly LibraryEntry[], random: () => number = Math.random,
  now = Date.now()): Track[] {
  const selected = smartMatches(preset.definition, library, now);
  for (let index = selected.length - 1; index > 0; index--) {
    const other = Math.min(index, Math.floor(random() * (index + 1)));
    [selected[index], selected[other]] = [selected[other], selected[index]];
  }
  return selected.slice(0, Math.min(preset.definition.limit, SMART_TRACK_LIMIT)).map(entry => entry.track);
}

/** Below this many matching tracks a preset is shown as having few tracks. */
export const MOOD_PRESET_FEW_TRACKS = 10;
export interface MoodPresetAvailability {
  /** Matching tracks before the preset's track limit. */
  count: number;
  few: boolean;
  /** Why nothing matched: no track has a dictionary position, or some do but none fit the ranges. */
  empty?: "no-known-position" | "no-match";
}
export type TrackPositions = ReadonlyMap<LibraryEntry, Vec3 | undefined>;
/** knownTrackPosition of every entry, computed once and shared by all presets. */
export const libraryPositions = (library: readonly LibraryEntry[]): TrackPositions =>
  new Map(library.map(entry => [entry, knownTrackPosition(entry.track)]));
export function moodPresetAvailability(preset: MoodPreset, library: readonly LibraryEntry[], now = Date.now(),
  positions: TrackPositions = libraryPositions(library)): MoodPresetAvailability {
  const position = (entry: LibraryEntry) => positions.has(entry) ? positions.get(entry) : knownTrackPosition(entry.track);
  const count = smartMatches(preset.definition, library, now, position).length;
  if (count) return { count, few: count < MOOD_PRESET_FEW_TRACKS };
  return { count, few: true, empty: library.some(entry => position(entry)) ? "no-match" : "no-known-position" };
}
/** Availability of every preset, computing each track's position only once. */
export function moodPresetsAvailability(library: readonly LibraryEntry[], now = Date.now()): Record<MoodPresetId, MoodPresetAvailability> {
  const positions = libraryPositions(library);
  return Object.fromEntries(MOOD_PRESETS.map(preset => [preset.id, moodPresetAvailability(preset, library, now, positions)])) as Record<MoodPresetId, MoodPresetAvailability>;
}
