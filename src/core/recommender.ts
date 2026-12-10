import { cosine, normalizeTag, tasteProfile, trackVector } from "./features";
import { canonicalTagNames } from "./tag-vocabulary";
import type { LibraryEntry, PeerState, Recommendation, RecommendationReason, Track } from "./types";

/**
 * 推薦アルゴリズム (ユーザーベース協調フィルタリング + 内容ベースのハイブリッド)
 *
 * 1. ピア類似度  sim(me, p) = 0.6·max(0, cos(好みベクトル)) + 0.4·いいね曲の重なり
 *    - 好みベクトルは 256 次元 (FEATURE_DIM)。3 次元座標は発見・表示用で、類似度は高次元で測る
 *    - mistlib の AOI に入っている「近くのピア」は 1.15 倍
 * 2. CF スコア   cf(t) = Σ_{p∈raters(t)} sim(p)·rating(p,t) / (Σ_{p∈raters(t)} sim(p) + SHRINK)
 *    - 評価したピアの類似度加重平均を SHRINK で 0 側へ縮める。値域は固定の [0,1) なので
 *      「好みの遠いピア 1 人だけが推した曲」(sim 0.2 → 0.17) は「近いピア 3 人の曲」(sim 0.8×3 → 0.71) より低い
 * 3. 内容スコア  content(t) = max(0, cos(自分の好み, 曲ベクトル))
 * 4. score = 0.65·cf + 0.35·content。自分が既に知っている曲・嫌いな曲は除外
 * 5. 多様性: 同じアーティストが続くたびに 0.7 倍して並べ直す (貪欲 MMR)
 */

const SHRINK = 1;
const W_CF = 0.65;
const W_CONTENT = 0.35;
const NEARBY_BOOST = 1.15;
const SAME_ARTIST_DECAY = 0.7;
const LIKED_RATING = 0.8;

/** 同じ曲を ID 体系 (yt:/sp:) を越えて同一視するためのキー群。 */
export function trackKeys(t: Track): string[] {
  const keys = [t.id];
  if (t.youtubeId) keys.push(`yt:${t.youtubeId}`);
  if (t.spotifyId) keys.push(`sp:${t.spotifyId}`);
  const title = normalizeTag(t.title).replace(/\(.*?\)|\[.*?\]|official|music video|mv|lyrics?/g, "").replace(/\s+/g, " ").trim();
  const artist = normalizeTag(t.artist);
  if (title && artist) keys.push(`ta:${artist}|${title}`);
  return keys;
}

/**
 * trackKeys のいずれかが一致する曲を 1 グループにまとめ、各グループの識別キーの和集合を返す。
 * 後から来た重複曲だけが持つキー (Spotify ID など) も失わないので、入力順で結果が変わらない。
 */
export function trackKeyGroups(tracks: readonly Track[]): Set<string>[] {
  let groups: Set<string>[] = [];
  for (const t of tracks) {
    const merged = new Set(trackKeys(t));
    const rest: Set<string>[] = [];
    for (const g of groups) {
      if ([...g].some((k) => merged.has(k))) for (const k of g) merged.add(k);
      else rest.push(g);
    }
    groups = [...rest, merged];
  }
  return groups;
}

export interface PeerSimilarity {
  peer: PeerState;
  sim: number;
}

export function peerSimilarities(library: readonly LibraryEntry[], peers: readonly PeerState[]): PeerSimilarity[] {
  const me = tasteProfile(library);
  const myLiked = new Set<string>();
  const myLikedGroups = trackKeyGroups(library.filter((e) => e.liked).map((e) => e.track));
  for (const g of myLikedGroups) for (const k of g) myLiked.add(k);
  const myLikedCount = myLikedGroups.length;
  const coldStart = myLiked.size === 0 && me.vector.every((x) => x === 0);

  return peers.map((peer) => {
    let sim: number;
    if (coldStart) {
      sim = 0.5;
    } else {
      const taste = Math.max(0, cosine(me.vector, peer.profile.vector));
      const theirLiked = trackKeyGroups(peer.tracks.filter((s) => s.rating >= LIKED_RATING).map((s) => s.track));
      let overlap = 0;
      if (myLikedCount > 0 && theirLiked.length > 0) {
        const hits = theirLiked.filter((g) => [...g].some((k) => myLiked.has(k))).length;
        // 集合のコサイン類似度 |A∩B| / sqrt(|A||B|)。重複曲で水増しされないよう双方をグループ化してから数える
        overlap = Math.min(hits, myLikedCount) / Math.sqrt(myLikedCount * theirLiked.length);
      }
      sim = 0.6 * taste + 0.4 * Math.min(1, overlap);
    }
    if (peer.nearby) sim *= NEARBY_BOOST;
    return { peer, sim };
  });
}

export interface RecommendOptions {
  limit?: number;
  similarities?: readonly PeerSimilarity[];
}

export function recommend(
  library: readonly LibraryEntry[],
  peers: readonly PeerState[],
  opts: RecommendOptions = {},
): Recommendation[] {
  const limit = opts.limit ?? 30;
  const me = tasteProfile(library);
  const known = new Set<string>();
  for (const e of library) for (const k of trackKeys(e.track)) known.add(k);

  const sims = (opts.similarities ?? peerSimilarities(library, peers)).filter((s) => s.sim > 0);

  interface Cand {
    track: Track;
    cfSum: number;
    /** この曲を共有したピアの類似度の合計 (CF の分母)。 */
    raterSim: number;
    likedBy: number;
    topPeer?: { id: string; name: string; sim: number };
  }
  const cands = new Map<string, Cand>();
  const keyIndex = new Map<string, string>();

  for (const { peer, sim } of sims) {
    const seenInPeer = new Set<string>();
    for (const shared of peer.tracks) {
      const keys = trackKeys(shared.track);
      if (keys.some((k) => known.has(k))) continue;
      const primary = keys.map((k) => keyIndex.get(k)).find(Boolean) ?? keys[0];
      if (seenInPeer.has(primary)) continue;
      seenInPeer.add(primary);
      for (const k of keys) keyIndex.set(k, primary);

      let c = cands.get(primary);
      if (!c) {
        c = { track: shared.track, cfSum: 0, raterSim: 0, likedBy: 0 };
        cands.set(primary, c);
      } else if (!c.track.youtubeId && shared.track.youtubeId) {
        c.track = { ...c.track, ...shared.track, tags: mergeTags(c.track.tags, shared.track.tags) };
      }
      c.cfSum += sim * shared.rating;
      c.raterSim += sim;
      if (shared.rating >= LIKED_RATING) c.likedBy += 1;
      if (!c.topPeer || sim > c.topPeer.sim) c.topPeer = { id: peer.id, name: peer.name, sim };
    }
  }

  const scored = [...cands.values()].map((c) => {
    const cf = c.cfSum / (c.raterSim + SHRINK);
    const content = Math.max(0, cosine(me.vector, trackVector(c.track)));
    return { c, cf, content };
  });

  const myTags = new Set(library.filter((e) => e.liked).flatMap((e) => e.track.tags.flatMap(canonicalTagNames)));
  const ranked = scored.map(({ c, cf, content }) => {
    const reasons: RecommendationReason[] = [];
    if (c.likedBy > 0) reasons.push({ type: "peer-likes", count: c.likedBy });
    if (c.topPeer && c.topPeer.sim >= 0.5) {
      reasons.push({ type: "similar-peer", peerId: c.topPeer.id, ...(c.topPeer.name ? { name: c.topPeer.name } : {}) });
    }
    if (content >= 0.3) {
      const tags = new Set(c.track.tags.flatMap(canonicalTagNames));
      const common = [...tags].filter((tag) => myTags.has(tag)).slice(0, 2);
      if (common.length) reasons.push({ type: "shared-tags", tags: common });
    }
    return {
      track: c.track,
      score: W_CF * cf + W_CONTENT * content,
      likedBy: c.likedBy,
      reasons,
    } satisfies Recommendation;
  });

  return diversify(ranked, limit);
}

function mergeTags(a: string[], b: string[]): string[] {
  return [...new Set([...a, ...b])].slice(0, 24);
}

/** 同じアーティストが上位に固まらないよう、選ぶたびに同アーティスト候補を減衰させる。 */
export function diversify(items: Recommendation[], limit: number): Recommendation[] {
  const pool = [...items];
  const picked: Recommendation[] = [];
  const artistCount = new Map<string, number>();
  while (picked.length < limit && pool.length > 0) {
    let best = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const n = artistCount.get(normalizeTag(pool[i].track.artist)) ?? 0;
      const s = pool[i].score * Math.pow(SAME_ARTIST_DECAY, n);
      if (s > bestScore) {
        bestScore = s;
        best = i;
      }
    }
    const [item] = pool.splice(best, 1);
    const a = normalizeTag(item.track.artist);
    artistCount.set(a, (artistCount.get(a) ?? 0) + 1);
    picked.push(item);
  }
  return picked;
}
