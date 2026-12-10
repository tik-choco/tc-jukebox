import { RADIO_MAX_ARTIST_LENGTH } from "../core/radio";
import type { RadioCandidateInput, RadioSeed } from "../core/radio";
import type { LibraryEntry, Recommendation, Track } from "../core/types";
import type { Consent } from "./consent";
import { recommendationsAllowed } from "./consent";
import type { FriendState } from "./friends";
import type { ListenView } from "./listen";
import { localizedMessage as t } from "./localized-message";
import { isMoodPresetId, moodPreset, moodPresetAxesMatch } from "./mood-presets";
import type { PlayerView } from "./messages";

/** Radio end notices older than this are not shown when a page opens later. */
export const RADIO_ENDED_NOTICE_MS = 60_000;

/** Display name of a radio, shown where a playlist name would be. */
export function radioName(seed: RadioSeed): string {
  if (seed.kind === "taste") return t("radioForYou");
  if (seed.kind === "preset") {
    const preset = isMoodPresetId(seed.id) ? moodPreset(seed.id) : undefined;
    return preset ? t("radioNameOfPreset", t(preset.nameKey)) : t("radioForYou");
  }
  return t("radioNameOf", seed.kind === "artist" ? seed.artist : seed.track.title);
}

/** Adds a preset radio's filter: only candidates whose dictionary position lies in the preset's axis ranges are picked. */
export function withRadioFilter<T extends object>(seed: RadioSeed | undefined, sources: T): T & Pick<RadioCandidateInput, "accept"> {
  if (seed?.kind !== "preset") return sources;
  const preset = isMoodPresetId(seed.id) ? moodPreset(seed.id) : undefined;
  return { ...sources, accept: (track: Track) => preset !== undefined && moodPresetAxesMatch(preset, track) };
}

/** Candidates the radio may draw from: consented recommendations and current friends' libraries only. */
export function radioCandidateSources(data: {
  library: readonly LibraryEntry[];
  recommendations: readonly Recommendation[];
  consent?: Consent;
  friendState?: Pick<FriendState, "friends" | "libraries">;
}): Pick<RadioCandidateInput, "library" | "recommendations" | "friends"> {
  const state = data.friendState;
  const friends = (state?.friends ?? []).flatMap(friend => {
    const library = state && Object.hasOwn(state.libraries, friend.did) ? state.libraries[friend.did] : undefined;
    return library ? [{ tracks: library.tracks }] : [];
  });
  return {
    library: data.library,
    recommendations: recommendationsAllowed(data.consent) ? data.recommendations : [],
    friends,
  };
}

/** True while following a listen-together host, when only the host may start playback. */
export function listenFollowing(view: ListenView | undefined): boolean {
  return view?.role === "member" && view.status === "synced";
}

/** Whether an artist radio can be offered for this track. */
export function artistRadioAvailable(track: Track): boolean {
  const artist = track.artist.trim();
  return !track.localAudioId && artist.length > 0 && artist.length <= RADIO_MAX_ARTIST_LENGTH;
}

/** chrome.storage.session key holding the `at` of the last radio end any page announced. */
export const RADIO_ENDED_NOTIFIED_KEY = "radioEndedNotified";

type SessionArea = Pick<chrome.storage.StorageArea, "get" | "set">;

/**
 * Returns a function that tells whether a radio end should be announced. Each end is announced
 * once across the extension pages (recorded in chrome.storage.session); without session storage
 * it falls back to once per page. Ends from long before the page opened are skipped.
 */
export function createRadioEndedNotice(now: () => number = Date.now,
  session: () => SessionArea | undefined = () => globalThis.chrome?.storage?.session) {
  let last: number | undefined;
  return async (ended: PlayerView["radioEnded"]): Promise<boolean> => {
    if (!ended || ended.at === last) return false;
    last = ended.at;
    if (now() - ended.at > RADIO_ENDED_NOTICE_MS) return false;
    const area = session();
    if (!area) return true;
    try {
      const stored = (await area.get(RADIO_ENDED_NOTIFIED_KEY))?.[RADIO_ENDED_NOTIFIED_KEY];
      if (typeof stored === "number" && stored >= ended.at) return false;
      await area.set({ [RADIO_ENDED_NOTIFIED_KEY]: ended.at });
    } catch { /* Session storage unavailable: dedupe within this page only. */ }
    return true;
  };
}
