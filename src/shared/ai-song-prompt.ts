import { localizedLanguage, localizedMessage as t } from "./localized-message";
import { entryWeight, tasteProfile } from "../core/features";
import { canonicalTagNames } from "../core/tag-vocabulary";
import type { LibraryEntry } from "../core/types";
import { hasRestrictedSpotifyMetadata } from "./spotify-metadata";

/** Build an editable suggestion entirely on this device. */
export function aiSongPreferencePrompt(fullLibrary: readonly LibraryEntry[]): string {
  // Tags and mood derived from Spotify metadata never go into text that is sent to an AI.
  const library = fullLibrary.filter(entry => !hasRestrictedSpotifyMetadata(entry));
  const scores = new Map<string, number>();
  for (const entry of library) {
    const weight = entryWeight(entry);
    if (weight <= 0) continue;
    const canonical = new Set(entry.track.tags.flatMap(canonicalTagNames));
    for (const tag of canonical) {
      scores.set(tag, (scores.get(tag) ?? 0) + weight);
    }
  }
  const tags = [...scores].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([tag]) => tag);
  const position = tasteProfile(library).position;
  const language = localizedLanguage();
  const tagList = new Intl.ListFormat(language, { style: "narrow", type: "conjunction" });
  const moodList = new Intl.ListFormat(language, { style: "long", type: "conjunction" });
  const mood = [position[0] > 0.15 ? t("aiPromptEnergyHigh") : position[0] < -0.15 ? t("aiPromptEnergyLow") : t("aiPromptEnergyMid"),
    position[1] > 0.15 ? t("aiPromptMoodBright") : position[1] < -0.15 ? t("aiPromptMoodCalm") : t("aiPromptMoodWarm"),
    position[2] > 0.15 ? t("aiPromptSoundElectronic") : position[2] < -0.15 ? t("aiPromptSoundAcoustic") : t("aiPromptSoundBalanced")];
  const moodText = moodList.format(mood);
  return (tags.length
    ? t("aiPromptTemplateWithTags", tagList.format(tags), moodText)
    : t("aiPromptTemplate", moodText)).slice(0, 500);
}
