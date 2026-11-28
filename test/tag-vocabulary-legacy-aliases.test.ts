import { expect, it } from "vitest";
import { normalizeTag } from "../src/core/features";
import { resolveTag } from "../src/core/tag-vocabulary";

/** Frozen aliases from the pre-vocabulary normalizeTag implementation. */
const LEGACY_TAG_ALIASES: Record<string, string> = {
  "jpop": "j-pop", "j pop": "j-pop", "jポップ": "j-pop",
  "jrock": "j-rock", "j rock": "j-rock",
  "kpop": "k-pop", "k pop": "k-pop",
  "hiphop": "hip hop", "hip-hop": "hip hop", "ヒップホップ": "hip hop",
  "r and b": "r&b", "r & b": "r&b",
  "dnb": "drum and bass", "drum n bass": "drum and bass", "drum & bass": "drum and bass",
  "lo fi": "lo-fi", "ローファイ": "lo-fi",
  "アニソン": "anisong", "アニメ": "anime", "ボカロ": "vocaloid", "ボーカロイド": "vocaloid",
  "歌い手": "utaite", "アイドル": "idol", "シティポップ": "city pop", "演歌": "enka",
  "ジャズ": "jazz", "クラシック": "classical", "ロック": "rock", "メタル": "metal",
  "ポップ": "pop", "エレクトロ": "electronic", "テクノ": "techno", "ハウス": "house",
  "バラード": "ballad", "ゲーム音楽": "game music", "サントラ": "soundtrack",
  "作業用": "study", "睡眠用": "sleep", "チル": "chill",
};

it("resolves all 39 legacy aliases without changing their stored normalization", () => {
  expect(Object.keys(LEGACY_TAG_ALIASES)).toHaveLength(39);
  for (const [alias, canonical] of Object.entries(LEGACY_TAG_ALIASES)) {
    expect(normalizeTag(alias), alias).toBe(canonical);
    expect(resolveTag(alias).canonical, alias).toBe(canonical);
  }
});
