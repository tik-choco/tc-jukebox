import { TAG_VOCABULARY } from "../../src/core/tag-vocabulary-data";
import type { LibraryEntry } from "../../src/core/types";

/** Same seeded genre-shift fixture used for the protocol-v3 sharing measurements. */
export function sharedLibraryFixture(count: number, mode: "mixed" | "shift"): LibraryEntry[] {
  let seed = 20261129;
  const random = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * limit);
  };
  const names = TAG_VOCABULARY.map(({ name }) => name);
  const styles = ["deep house", "techno", "progressive house", "chillstep", "dubstep", "electronic", "breakbeat", "drum and bass",
    "indie rock", "hardcore punk", "metalcore", "doom metal", "jazz", "classical", "bossa nova", "city pop"];
  return Array.from({ length: count }, (_, index) => {
    const clustered = random(10) < 7;
    const era = mode === "shift" && index >= 190 ? 8 : 0;
    const main = clustered ? styles[era + random(mode === "shift" ? 8 : 16)] : names[random(names.length)];
    const secondary = random(10) < 5 ? names[random(names.length)] : ["ambient", "rock", "pop", "jazz", "electronic"][random(5)];
    const mood = ["chill", "instrumental", "uplifting", "melancholic", "energetic", "acoustic", "dance"][random(7)];
    const artist = ["Yoru Ensemble", "Harbor Lights", "Redwood Collective", "夜の空", "North Studio", "Velvet Transit"][random(6)] + " " + (1 + random(23));
    const title = ["Evening Session", "Blue Hours", "星の軸", "Morning Shore", "Autumn Echo", "Night Train"][random(6)] + " " + (index + 1);
    const youtubeId = index % 23 !== 0 ? "dummy" + (index + 1).toString(36).padStart(6, "0") : undefined;
    const tags = [...new Set([main, secondary, mood])];
    return {
      track: { id: youtubeId ? "yt:" + youtubeId : "manual:" + index, title, artist, youtubeId,
        tags,
        artwork: youtubeId && "https://i.ytimg.com/vi/" + youtubeId + "/hqdefault.jpg", durationSec: 160 + random(200) },
      listenerTags: tags,
      addedAt: 1764388700000 + index, liked: random(10) < 3, disliked: random(31) === 0,
      plays: random(16), skips: random(7), shared: index % 9 !== 0,
    };
  });
}
