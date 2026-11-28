import { entryWeight, tasteProfile } from "../core/features";
import { canonicalTagNames } from "../core/tag-vocabulary";
import type { LibraryEntry } from "../core/types";

/** Build an editable suggestion entirely on this device. */
export function aiSongPreferencePrompt(library: readonly LibraryEntry[]): string {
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
  const mood = [position[0] > 0.15 ? "エネルギッシュ" : position[0] < -0.15 ? "穏やか" : "自然な抑揚",
    position[1] > 0.15 ? "明るい雰囲気" : position[1] < -0.15 ? "落ち着いた雰囲気" : "親しみやすい雰囲気",
    position[2] > 0.15 ? "電子的な音色" : position[2] < -0.15 ? "アコースティックな音色" : "バランスのよい音色"];
  return `私の好みに合うオリジナル曲を作ってください。${tags.length ? `好きなタグは ${tags.join("、")} です。` : ""}${mood.join("、")}を取り入れてください。`.slice(0, 500);
}
