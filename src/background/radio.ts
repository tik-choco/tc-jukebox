import { RADIO_MAX_ARTIST_LENGTH, radioTrackKeys } from "../core/radio";
import type { RadioCandidateInput, RadioSeed } from "../core/radio";
import type { LibraryEntry, Track } from "../core/types";
import { radioCandidateSources, withRadioFilter } from "../shared/radio";
import { isMoodPresetId } from "../shared/mood-presets";
import type { LocalData, RadioState } from "../shared/storage";
import { localizedError } from "../shared/localized-message";
import { validatePlaylistTrack } from "./playlist-validation";

/** Tracks added per refill. */
export const RADIO_REFILL_COUNT = 10;
/** Refill once this many tracks or fewer remain after the current one. */
export const RADIO_REFILL_THRESHOLD = 2;
export const MAX_RADIO_HISTORY = 500;

type RadioData = Pick<LocalData, "library" | "recommendations" | "player">
  & Partial<Pick<LocalData, "radio" | "consent" | "friendState">>;

/** The radio state, only while the player is actually playing a radio. */
export function activeRadio(data: Pick<RadioData, "player" | "radio">): RadioState | undefined {
  const radio = data.radio;
  if (data.player.source !== "radio" || !radio || typeof radio !== "object" || !Array.isArray(radio.history)) return;
  const kind = radio.seed?.kind;
  // A seed of an unknown kind or preset (from a newer version) is treated as no radio.
  return kind === "track" || kind === "artist" || kind === "taste" || (kind === "preset" && isMoodPresetId(radio.seed.id)) ? radio : undefined;
}

/**
 * Stored candidates the radio may use: consented recommendations and current friends' libraries only.
 * A preset radio also gets a filter that picks only candidates in the preset's axis ranges.
 */
export function radioCandidates(data: RadioData, seed?: RadioSeed): Pick<RadioCandidateInput, "library" | "recommendations" | "friends" | "accept"> {
  return withRadioFilter(seed, radioCandidateSources(data));
}

/** Identity keys used in the radio history, with the matching library entry's alias keys. */
export function radioHistoryKeys(track: Track, library: readonly LibraryEntry[]): string[] {
  const base = radioTrackKeys(track);
  if (track.localAudioId !== undefined) return base;
  const entry = library.find(item => item.track.localAudioId === undefined
    && radioTrackKeys(item.track).some(key => base.includes(key)));
  return radioTrackKeys(track, entry?.aliasKeys);
}

/** Adds one played track; a track already in the history is not added again. */
export function addRadioHistory(history: readonly (readonly string[])[], keys: readonly string[]): string[][] | undefined {
  if (!keys.length || history.some(item => item.some(key => keys.includes(key)))) return;
  return [...history.map(item => [...item]), [...keys]].slice(-MAX_RADIO_HISTORY);
}

/** Validates a radio-start seed received from a page. */
export function parseRadioSeed(value: unknown): RadioSeed {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw localizedError("radioInvalidSeed");
  const raw = value as Record<string, unknown>;
  if (raw.kind === "taste") return { kind: "taste" };
  if (raw.kind === "artist") {
    const artist = typeof raw.artist === "string" ? raw.artist.trim() : "";
    if (!artist || artist.length > RADIO_MAX_ARTIST_LENGTH) throw localizedError("radioInvalidSeed");
    return { kind: "artist", artist };
  }
  if (raw.kind === "track") return { kind: "track", track: validatePlaylistTrack(raw.track) };
  if (raw.kind === "preset" && isMoodPresetId(raw.id)) return { kind: "preset", id: raw.id };
  throw localizedError("radioInvalidSeed");
}
