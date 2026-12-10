import { FEATURE_DIM, FEATURE_WEIGHTS, PROJECTION_SEED } from "./constants";
import { lookupTagPosition, resolveTag } from "./tag-vocabulary";
import type { LibraryEntry, TasteProfile, Track, Vec3 } from "./types";

/** 保存済みデータ・照合キーとの互換性を保つための固定エイリアス。 */
const TAG_ALIASES: Record<string, string> = {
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

export function normalizeTag(raw: string): string {
  const t = raw.normalize("NFKC").toLowerCase().trim().replace(/[_\s]+/g, " ").replace(/^#/, "");
  return TAG_ALIASES[t] ?? t;
}

export function normalizeTags(raw: Iterable<string>, max = 24): string[] {
  const out: string[] = [];
  for (const r of raw) {
    const t = normalizeTag(r);
    if (!t || t.length > 40 || out.includes(t)) continue;
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

// ---- 数学ユーティリティ ----

export function dot(a: readonly number[], b: readonly number[]): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

export function norm(a: readonly number[]): number {
  return Math.sqrt(dot(a, a));
}

export function normalize(a: number[]): number[] {
  const n = norm(a);
  return n > 1e-9 ? a.map((x) => x / n) : a.map(() => 0);
}

export function cosine(a: readonly number[], b: readonly number[]): number {
  const na = norm(a);
  const nb = norm(b);
  if (na < 1e-9 || nb < 1e-9) return 0;
  return dot(a, b) / (na * nb);
}

export function distance3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

const clamp = (x: number, lo = -1, hi = 1) => Math.min(hi, Math.max(lo, x));

/** FNV-1a 32bit。全ピアで同じ結果になる決定的ハッシュ。 */
export function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// ---- 固定ランダム射影 (FEATURE_DIM → 3) ----
// 全ピアが同じシードで同じ行列を作るため、未知タグの座標も互いに比較できる。

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PROJECTION: number[][] = (() => {
  const rand = mulberry32(PROJECTION_SEED);
  const gauss = () => {
    const u = Math.max(rand(), 1e-12);
    const v = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  return [0, 1, 2].map(() => Array.from({ length: FEATURE_DIM }, gauss));
})();

export function project3(vec: readonly number[]): Vec3 {
  return [0, 1, 2].map((i) => clamp(dot(PROJECTION[i], vec) * FEATURE_WEIGHTS.projectionScale)) as Vec3;
}

// ---- 曲の特徴量 ----

/** タグとアーティストを feature hashing で FEATURE_DIM 次元へ写像する (符号付き)。 */
export function trackVector(track: Pick<Track, "tags" | "artist">): number[] {
  return trackVectorForDimension(track, FEATURE_DIM);
}

/** 衝突率の比較用。通常の特徴量と同じキー・符号・重みを指定次元で使う。 */
export function trackVectorForDimension(track: Pick<Track, "tags" | "artist">, dimension: number): number[] {
  if (!Number.isSafeInteger(dimension) || dimension < 1) throw new RangeError("dimension must be a positive safe integer");
  const v = new Array<number>(dimension).fill(0);
  const add = (key: string, w: number) => {
    const h = fnv1a(key);
    v[h % dimension] += (h & 0x80000000 ? -1 : 1) * w;
  };
  const tags = new Map<string, number>();
  // 保存済みタグは normalizeTag 単位なので「nu-disco」と「nu disco」が同居しうる。未解決キーも曲ごとに一度だけ数える。
  const unresolved = new Set<string>();
  for (const tag of track.tags) {
    const resolved = resolveTag(tag);
    const parts = resolved.parts ?? [{ resolution: resolved }];
    for (const { resolution } of parts) {
      if (!resolution.canonical && resolution.key) unresolved.add(resolution.key);
      for (const { name, weight } of resolution.matched) {
        tags.set(name, Math.max(tags.get(name) ?? 0, weight));
      }
    }
  }
  for (const key of unresolved) add(`tag:${key}`, FEATURE_WEIGHTS.exactOrUnresolvedTag);
  for (const [tag, weight] of tags) add(`tag:${tag}`, weight);
  const artist = normalizeTag(track.artist ?? "");
  if (artist) add(`artist:${artist}`, FEATURE_WEIGHTS.artist);
  return normalize(v);
}

/** 辞書で位置の分かるタグの座標 (同じ名前は 1 度だけ)。 */
function knownTagPositions(track: Pick<Track, "tags">): Readonly<Vec3>[] {
  const known = new Map<string, Readonly<Vec3>>();
  for (const tag of track.tags) {
    const resolved = resolveTag(tag);
    for (const part of resolved.parts?.map(({ resolution }) => resolution) ?? [resolved]) {
      for (const name of part.direct) {
        const position = lookupTagPosition(name);
        if (!position) continue;
        known.set(name, position);
        break;
      }
    }
  }
  return [...known.values()];
}

const meanPosition = (positions: readonly Readonly<Vec3>[]): Vec3 =>
  [0, 1, 2].map((i) => positions.reduce((s, p) => s + p[i], 0) / positions.length) as Vec3;

/**
 * 意味のある 3 軸座標を返す唯一の入口。辞書で位置の分かるタグの平均だけを使い、ハッシュ射影は混ぜない。
 * 位置の分かるタグが 1 つも無い曲は undefined。軸の条件やラジオはこれだけで判定する。
 */
export function knownTrackPosition(track: Pick<Track, "tags">): Vec3 | undefined {
  const positions = knownTagPositions(track);
  return positions.length ? meanPosition(positions).map((x) => clamp(x)) as Vec3 : undefined;
}

/** 曲の 3 次元座標。辞書で分かるジャンルは意味のある座標、残りは射影で補う。 */
export function trackPosition(track: Pick<Track, "tags" | "artist">): Vec3 {
  const positions = knownTagPositions(track);
  const projected = project3(trackVector(track));
  if (positions.length === 0) return projected.map((x) => x * FEATURE_WEIGHTS.unknownPosition) as Vec3;
  const mean = meanPosition(positions);
  return mean.map((m, i) => clamp(m * FEATURE_WEIGHTS.knownPosition + projected[i] * FEATURE_WEIGHTS.projectedPosition)) as Vec3;
}

// ---- ユーザーの好み ----

/** ライブラリの 1 曲がどれだけ好みを表すか。負値は「好みでない」方向。 */
export function entryWeight(e: LibraryEntry): number {
  if (e.disliked) return -1;
  let w = e.liked ? 1 : 0;
  w += Math.min(e.plays, 10) * 0.08;
  w -= Math.min(e.skips, 5) * 0.15;
  return w;
}

/** ピアに見せる評価値 0..1。 */
export function entryRating(e: LibraryEntry): number {
  if (e.disliked) return 0;
  if (e.liked) return 1;
  return clamp(0.3 + Math.min(e.plays, 8) * 0.05 - Math.min(e.skips, 5) * 0.1, 0, 0.7);
}

export function tasteProfile(library: readonly LibraryEntry[]): TasteProfile {
  const vec = new Array<number>(FEATURE_DIM).fill(0);
  const pos: Vec3 = [0, 0, 0];
  let posWeight = 0;
  for (const e of library) {
    const w = entryWeight(e);
    if (w === 0) continue;
    const tv = trackVector(e.track);
    for (let i = 0; i < FEATURE_DIM; i++) vec[i] += w * tv[i];
    if (w > 0) {
      const tp = trackPosition(e.track);
      for (let i = 0; i < 3; i++) pos[i] += w * tp[i];
      posWeight += w;
    }
  }
  const position = (posWeight > 0 ? pos.map((x) => clamp(x / posWeight)) : [0, 0, 0]) as Vec3;
  return { vector: normalize(vec), position };
}
