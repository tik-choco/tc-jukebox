import type { Vec3 } from "./types";

/**
 * 好み空間の 3 軸。
 *  X: エネルギー   (穏やか -1 ↔ +1 激しい)
 *  Y: ムード       (暗い・切ない -1 ↔ +1 明るい)
 *  Z: サウンド     (アコースティック -1 ↔ +1 エレクトロニック)
 *
 * 既知ジャンルはこの辞書で意味のある座標へ置き、未知タグは features.ts の
 * 固定ランダム射影で補う。全ピアが同じ辞書と射影を使うので座標を比較できる。
 */
export const AXIS_LABELS = ["エネルギー", "ムード", "サウンド"] as const;

export const GENRE_LEXICON: Record<string, Vec3> = {
  // ロック・メタル
  "rock": [0.55, 0.1, -0.35],
  "hard rock": [0.75, 0.0, -0.3],
  "metal": [0.95, -0.45, -0.2],
  "heavy metal": [0.95, -0.4, -0.2],
  "metalcore": [0.95, -0.55, 0.0],
  "punk": [0.85, 0.15, -0.35],
  "pop punk": [0.75, 0.45, -0.3],
  "emo": [0.6, -0.55, -0.3],
  "grunge": [0.6, -0.5, -0.4],
  "indie rock": [0.4, 0.05, -0.35],
  "alternative": [0.45, -0.1, -0.25],
  "shoegaze": [0.3, -0.35, -0.05],
  "post rock": [0.2, -0.25, -0.35],
  "math rock": [0.55, 0.15, -0.4],
  "j-rock": [0.65, 0.15, -0.25],
  "visual kei": [0.75, -0.35, -0.1],
  // ポップ
  "pop": [0.3, 0.6, 0.2],
  "j-pop": [0.35, 0.55, 0.15],
  "k-pop": [0.55, 0.6, 0.45],
  "idol": [0.55, 0.75, 0.3],
  "city pop": [0.1, 0.55, 0.05],
  "synthpop": [0.4, 0.35, 0.75],
  "dream pop": [-0.2, 0.0, 0.25],
  "indie pop": [0.15, 0.4, 0.0],
  "bedroom pop": [-0.2, 0.15, 0.15],
  "anime": [0.55, 0.5, 0.25],
  "anisong": [0.6, 0.5, 0.2],
  "vocaloid": [0.55, 0.3, 0.65],
  "utaite": [0.45, 0.3, 0.4],
  "game music": [0.35, 0.35, 0.45],
  "soundtrack": [0.0, 0.05, 0.0],
  // エレクトロニック
  "electronic": [0.45, 0.2, 0.9],
  "edm": [0.85, 0.55, 0.95],
  "house": [0.6, 0.5, 0.85],
  "deep house": [0.3, 0.25, 0.85],
  "techno": [0.75, -0.15, 0.95],
  "trance": [0.7, 0.35, 0.9],
  "dubstep": [0.9, -0.2, 0.95],
  "drum and bass": [0.85, 0.05, 0.9],
  "future bass": [0.6, 0.55, 0.9],
  "hardcore": [0.95, 0.1, 0.9],
  "hyperpop": [0.75, 0.35, 0.95],
  "chiptune": [0.55, 0.6, 0.95],
  "synthwave": [0.35, 0.1, 0.85],
  "vaporwave": [-0.3, 0.05, 0.75],
  "lo-fi": [-0.55, 0.15, 0.45],
  "lofi": [-0.55, 0.15, 0.45],
  "chillhop": [-0.45, 0.3, 0.45],
  "ambient": [-0.9, 0.0, 0.55],
  "downtempo": [-0.45, -0.05, 0.6],
  "idm": [0.1, -0.2, 0.9],
  "glitch": [0.3, -0.25, 0.95],
  // ヒップホップ・R&B
  "hip hop": [0.55, 0.05, 0.45],
  "rap": [0.6, 0.0, 0.4],
  "trap": [0.7, -0.25, 0.65],
  "r&b": [0.05, 0.35, 0.3],
  "rnb": [0.05, 0.35, 0.3],
  "soul": [0.1, 0.45, -0.4],
  "funk": [0.6, 0.7, -0.15],
  "disco": [0.65, 0.8, 0.3],
  "reggae": [0.15, 0.6, -0.35],
  // ジャズ・クラシック・アコースティック
  "jazz": [-0.1, 0.25, -0.75],
  "smooth jazz": [-0.45, 0.35, -0.55],
  "bossa nova": [-0.45, 0.45, -0.85],
  "blues": [0.0, -0.3, -0.75],
  "classical": [-0.5, 0.05, -0.95],
  "piano": [-0.6, 0.0, -0.85],
  "orchestra": [0.0, 0.1, -0.85],
  "opera": [0.1, -0.05, -0.9],
  "acoustic": [-0.45, 0.25, -0.9],
  "folk": [-0.35, 0.15, -0.9],
  "singer-songwriter": [-0.35, 0.0, -0.75],
  "country": [0.15, 0.45, -0.8],
  "enka": [-0.2, -0.35, -0.65],
  "latin": [0.55, 0.7, -0.2],
  "world": [0.05, 0.3, -0.65],
  // ムード系タグ
  "chill": [-0.6, 0.25, 0.1],
  "relax": [-0.75, 0.3, -0.1],
  "sleep": [-0.95, 0.0, 0.1],
  "study": [-0.6, 0.1, 0.2],
  "workout": [0.9, 0.45, 0.5],
  "party": [0.85, 0.85, 0.6],
  "dance": [0.75, 0.7, 0.6],
  "happy": [0.4, 0.95, 0.1],
  "upbeat": [0.6, 0.8, 0.2],
  "sad": [-0.4, -0.9, -0.2],
  "melancholy": [-0.35, -0.8, -0.2],
  "dark": [0.2, -0.9, 0.3],
  "emotional": [0.0, -0.45, -0.2],
  "romantic": [-0.35, 0.45, -0.4],
  "epic": [0.7, 0.1, 0.0],
  "cinematic": [0.1, -0.05, -0.3],
  "instrumental": [-0.3, 0.0, 0.0],
  "ballad": [-0.5, -0.2, -0.45],
};

/** 長いキーから先に照合し、"japanese city pop" → "city pop" のように部分一致させる。 */
const LEXICON_KEYS = Object.keys(GENRE_LEXICON).sort((a, b) => b.length - a.length);

export function lookupGenre(tag: string): Vec3 | undefined {
  const exact = GENRE_LEXICON[tag];
  if (exact) return exact;
  for (const key of LEXICON_KEYS) {
    if (key.length < 3) continue;
    if (containsWord(tag, key)) return GENRE_LEXICON[key];
  }
  return undefined;
}

function containsWord(haystack: string, needle: string): boolean {
  let from = 0;
  while (true) {
    const i = haystack.indexOf(needle, from);
    if (i < 0) return false;
    const before = i === 0 ? " " : haystack[i - 1];
    const after = i + needle.length >= haystack.length ? " " : haystack[i + needle.length];
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    from = i + 1;
  }
}
