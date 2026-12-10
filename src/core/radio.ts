import { cosine, normalize, normalizeTag, tasteProfile, trackVector } from "./features";
import { trackKeys } from "./recommender";
import { keyGroupRoots } from "./track-groups";
import type { LibraryEntry, Recommendation, Track } from "./types";

/**
 * Radio track selection (pure). Picks continuation tracks for a "radio" started from a
 * track, an artist, or the listener's overall taste, using stored candidates only.
 */

/** IDs of the fixed mood presets (defined in shared/mood-presets). */
export type MoodPresetId = "focus" | "workout" | "chill" | "upbeat" | "mellow" | "acoustic";

export type RadioSeed =
  | { kind: "track"; track: Track }
  | { kind: "artist"; artist: string }
  | { kind: "taste" }
  /** Ranked like "taste"; `accept` limits which candidates are picked to the preset's axis ranges. */
  | { kind: "preset"; id: MoodPresetId };

/** Minimal shape of a friend's shared track (structurally compatible with shared FriendTrack). */
export interface RadioFriendTrack {
  track: Track;
  liked: boolean;
}

export interface RadioInput {
  seed: RadioSeed;
  library: readonly LibraryEntry[];
  /** Pass [] unless the listener consented to recommendations. */
  recommendations: readonly Recommendation[];
  /** Current friends only. */
  friends: readonly { tracks: readonly RadioFriendTrack[] }[];
  /**
   * Narrows which candidates may be picked (a preset radio). Rejected tracks still bridge and block their copies like disliked ones:
   * a track in the library is judged by its library copies only, other tracks by their merged tags.
   */
  accept?: (track: Track) => boolean;
  /** One entry per track this radio already played (its identity keys), oldest first (max 500). */
  history: readonly (readonly string[])[];
  /** Last tracks of the current queue (max 3), used for artist spacing across refills. */
  queueTail: readonly Track[];
  /** Currently playing track; always excluded. */
  current?: Track;
  /** Number of tracks wanted. */
  count: number;
  /** Injected random source in [0, 1). Non-finite values are treated as 0. */
  random: () => number;
}

export type RadioCandidateInput = Omit<RadioInput, "history" | "queueTail" | "count" | "random">;

/** Relaxation steps, applied in this order when candidates run out. */
export const RADIO_RELAXATIONS = ["none", "artist-spacing", "history-older-half", "history-all"] as const;
export type RadioRelaxation = (typeof RADIO_RELAXATIONS)[number];

export type RadioSource = "library" | "recommendations" | "friends";

export interface RadioCandidate {
  /** Representative track (prefers one with a YouTube ID), tags merged across duplicates. */
  track: Track;
  score: number;
  /** Union of identity keys over every merged duplicate. */
  keys: string[];
  /** Normalized artist used for spacing. */
  artistKey: string;
  sources: RadioSource[];
}

export interface RadioResult {
  tracks: Track[];
  /** Strongest relaxation actually used for any pick ("none" if all constraints held). */
  relaxation: RadioRelaxation;
  /** Deduplicated candidates before history and spacing rules. */
  candidateCount: number;
}

/** Longest artist name accepted as an artist radio starting point. */
export const RADIO_MAX_ARTIST_LENGTH = 120;
export const RADIO_MIN_CANDIDATES = 5;
export const RADIO_TOP_K = 30;
export const RADIO_ARTIST_GAP = 3;
export const RADIO_SEED_ARTIST_SHARE = 0.4;
const LIKE_BONUS = 0.15;
const FRIEND_LIKE_BONUS = 0.05;
const SKIP_PENALTY = 0.3;
/** Cosine scores cluster around 0.6-0.9, so weights use a power to favor the top. */
const WEIGHT_EXPONENT = 4;
const MIN_WEIGHT = 1e-4;

const SOURCE_ORDER: Record<RadioSource, number> = { library: 0, recommendations: 1, friends: 2 };

interface RawCandidate {
  track: Track;
  keys: string[];
  source: RadioSource;
  liked: boolean;
  friendLiked: boolean;
  plays: number;
  skips: number;
}

/** Identity keys, aligned with the background `entryKeys`: local-audio (AI) tracks match by ID only. */
export function radioTrackKeys(track: Track, aliasKeys?: readonly string[]): string[] {
  return identityKeys(track, aliasKeys);
}

function identityKeys(track: Track, aliasKeys?: readonly string[]): string[] {
  if (track.localAudioId !== undefined) return [track.id];
  return [...new Set([...trackKeys(track), ...(aliasKeys ?? [])])];
}

function seedArtistKey(seed: RadioSeed): string | undefined {
  return seed.kind === "artist" ? normalizeTag(seed.artist) : undefined;
}

/** Deduplicated, scored candidates sorted by score (desc). History and spacing are not applied. */
export function rankRadioCandidates(input: RadioCandidateInput): RadioCandidate[] {
  if (seedArtistKey(input.seed) === "") return [];
  const raw: RawCandidate[] = [];
  const blocked = new Set<string>();
  for (const entry of input.library) {
    const keys = identityKeys(entry.track, entry.aliasKeys);
    if (entry.disliked) {
      keys.forEach(key => blocked.add(key));
      continue;
    }
    raw.push({ track: entry.track, keys, source: "library", liked: entry.liked, friendLiked: false, plays: entry.plays, skips: entry.skips });
  }
  for (const item of input.recommendations) {
    raw.push({ track: item.track, keys: identityKeys(item.track), source: "recommendations", liked: false, friendLiked: false, plays: 0, skips: 0 });
  }
  for (const friend of input.friends) {
    for (const item of friend.tracks) {
      if (item.track.localAudioId !== undefined) continue;
      raw.push({ track: item.track, keys: identityKeys(item.track), source: "friends", liked: false, friendLiked: item.liked, plays: 0, skips: 0 });
    }
  }
  raw.sort((a, b) => SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source] || compare(a.track.id, b.track.id));
  if (input.current) identityKeys(input.current).forEach(key => blocked.add(key));
  if (input.seed.kind === "track") identityKeys(input.seed.track).forEach(key => blocked.add(key));

  const roots = keyGroupRoots(raw.map(item => item.keys));
  const groups = new Map<number, RawCandidate[]>();
  raw.forEach((item, index) => {
    const members = groups.get(roots[index]);
    if (members) members.push(item);
    else groups.set(roots[index], [item]);
  });

  const seedVector = radioSeedVector(input.seed, input.library, input.friends);
  const results: RadioCandidate[] = [];
  for (const members of groups.values()) {
    const keys = [...new Set(members.flatMap(item => item.keys))];
    if (keys.some(key => blocked.has(key))) continue;
    const representative = [...members].sort((a, b) =>
      Number(!a.track.youtubeId) - Number(!b.track.youtubeId)
      || SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source]
      || compare(a.track.id, b.track.id))[0];
    const track = { ...representative.track, tags: [...new Set(members.flatMap(item => item.track.tags))] };
    if (input.accept) {
      const own = members.filter(item => item.source === "library");
      if (own.length ? !own.every(item => input.accept!(item.track)) : !input.accept(track)) continue;
    }
    const plays = members.reduce((sum, item) => sum + Math.max(0, item.plays || 0), 0);
    const skips = members.reduce((sum, item) => sum + Math.max(0, item.skips || 0), 0);
    let score = Math.max(0, cosine(seedVector, trackVector(track)));
    if (members.some(item => item.liked)) score += LIKE_BONUS;
    else if (members.some(item => item.friendLiked)) score += FRIEND_LIKE_BONUS;
    if (skips >= 3 && skips > plays * 2) score -= SKIP_PENALTY;
    results.push({
      track,
      score: Number.isNaN(score) ? 0 : Math.max(0, score),
      keys,
      artistKey: normalizeTag(track.artist ?? ""),
      sources: [...new Set(members.map(item => item.source))],
    });
  }
  return results.sort((a, b) => b.score - a.score || compare(a.track.id, b.track.id));
}

/** Whether a radio can start: needs at least RADIO_MIN_CANDIDATES deduplicated candidates. */
export function canStartRadio(input: RadioCandidateInput): boolean {
  return rankRadioCandidates(input).length >= RADIO_MIN_CANDIDATES;
}

/**
 * Pick up to `count` tracks. Same `random` sequence gives the same result.
 *
 * Every pick first tries strict artist spacing, then relaxed spacing, at the current history
 * level; only if both fail is history relaxed further (older half, then all). History relaxation
 * persists for the rest of the call; spacing is re-tried strictly for every pick.
 * Strict spacing: track/taste radio keeps an artist out of the last 3 slots; artist radio forbids
 * back-to-back artists and caps the seed artist at 40% of `count`. Relaxed spacing still forbids
 * back-to-back artists; that is dropped only when the result would otherwise be empty.
 */
export function pickRadioTracks(input: RadioInput): RadioResult {
  const ranked = rankRadioCandidates(input);
  const count = Number.isFinite(input.count) ? Math.max(0, Math.floor(input.count)) : 0;
  const result = (tracks: Track[], level: number): RadioResult =>
    ({ tracks, relaxation: RADIO_RELAXATIONS[level], candidateCount: ranked.length });
  if (count === 0 || ranked.length === 0) return result([], 0);

  const history = input.history;
  const historySets = [
    new Set(history.flat()),
    new Set(history.slice(Math.floor(history.length / 2)).flat()),
    new Set<string>(),
  ];
  const seedArtist = seedArtistKey(input.seed);
  const seedArtistCap = Math.max(1, Math.floor(count * RADIO_SEED_ARTIST_SHARE));

  const picked: RadioCandidate[] = [];
  const pickedSet = new Set<RadioCandidate>();
  const sequence: string[] = input.queueTail.map(track => normalizeTag(track.artist ?? ""));
  let historyLevel = 0;
  let maxLevel = 0;
  let seedArtistCount = 0;

  type Spacing = "strict" | "relaxed" | "off";
  const eligible = (candidate: RadioCandidate, historySet: Set<string>, spacing: Spacing): boolean => {
    if (pickedSet.has(candidate)) return false;
    if (candidate.keys.some(key => historySet.has(key))) return false;
    if (spacing === "off" || !candidate.artistKey) return true;
    const last = sequence[sequence.length - 1];
    if (last === candidate.artistKey) return false;
    if (spacing === "relaxed") return true;
    if (seedArtist !== undefined) return candidate.artistKey !== seedArtist || seedArtistCount < seedArtistCap;
    return !sequence.slice(-RADIO_ARTIST_GAP).includes(candidate.artistKey);
  };

  while (picked.length < count) {
    let pool: RadioCandidate[] = [];
    let level = 0;
    search: for (let h = historyLevel; h < historySets.length; h++) {
      for (const spacing of ["strict", "relaxed"] as const) {
        pool = ranked.filter(candidate => eligible(candidate, historySets[h], spacing));
        if (pool.length > 0) {
          historyLevel = h;
          level = h > 0 ? h + 1 : spacing === "strict" ? 0 : 1;
          break search;
        }
      }
    }
    if (pool.length === 0 && picked.length === 0) {
      pool = ranked.filter(candidate => eligible(candidate, historySets[2], "off"));
      level = history.length > 0 ? RADIO_RELAXATIONS.length - 1 : 1;
    }
    if (pool.length === 0) break;
    maxLevel = Math.max(maxLevel, level);
    const choice = weightedPick(pool.slice(0, RADIO_TOP_K), input.random);
    picked.push(choice);
    pickedSet.add(choice);
    sequence.push(choice.artistKey);
    if (seedArtist !== undefined && choice.artistKey === seedArtist) seedArtistCount++;
  }
  return result(picked.map(candidate => candidate.track), maxLevel);
}

function radioSeedVector(seed: RadioSeed, library: readonly LibraryEntry[], friends: RadioInput["friends"]): number[] {
  if (seed.kind === "track") return trackVector(seed.track);
  // A preset radio ranks its already narrowed candidates by the listener's taste among them.
  if (seed.kind === "taste" || seed.kind === "preset") return tasteProfile(library).vector;
  const artist = normalizeTag(seed.artist);
  const tracks = [
    ...library.filter(entry => !entry.disliked).map(entry => entry.track),
    ...friends.flatMap(friend => friend.tracks.map(item => item.track)),
  ].filter(track => normalizeTag(track.artist ?? "") === artist);
  if (tracks.length === 0) return trackVector({ tags: [], artist: seed.artist });
  const sum = new Array<number>(trackVector(tracks[0]).length).fill(0);
  for (const track of tracks) trackVector(track).forEach((value, index) => { sum[index] += value; });
  return normalize(sum.map(value => value / tracks.length));
}

function weightedPick(pool: readonly RadioCandidate[], random: () => number): RadioCandidate {
  const weights = pool.map(candidate => Math.max(MIN_WEIGHT, candidate.score ** WEIGHT_EXPONENT));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const raw = random();
  const value = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 1 - Number.EPSILON) : 0;
  let threshold = value * total;
  for (let index = 0; index < pool.length; index++) {
    threshold -= weights[index];
    if (threshold < 0) return pool[index];
  }
  return pool[pool.length - 1];
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
