import { describe, expect, it } from "vitest";
import { FEATURE_DIM, PROTOCOL_VERSION } from "../src/core/constants";
import { cosine, distance3, fnv1a, normalizeTag, project3, tasteProfile, trackPosition, trackVector, trackVectorForDimension } from "../src/core/features";
import { lookupGenre } from "../src/core/lexicon";
import { decodeWire, encodeWire, sanitizeArtwork, sanitizeProfile } from "../src/core/protocol";
import { peerSimilarities, recommend, trackKeys } from "../src/core/recommender";
import type { LibraryEntry, PeerState, Track } from "../src/core/types";

let n = 0;
const ytId = () => `vid${String(n++).padStart(8, "0")}`;
const track = (title: string, artist: string, tags: string[]): Track => {
  const youtubeId = ytId();
  return { id: `yt:${youtubeId}`, youtubeId, title, artist, tags };
};
const entry = (t: Track, liked = true): LibraryEntry => ({
  track: t, liked, disliked: false, plays: 0, skips: 0, addedAt: 0, shared: true,
});
const peer = (id: string, likes: Track[], nearby = false): PeerState => {
  const lib = likes.map((t) => entry(t));
  return { id, name: id, profile: tasteProfile(lib), tracks: likes.map((t) => ({ track: t, rating: 1 })), lastSeen: 0, nearby };
};

describe("features", () => {
  it("タグ表記ゆれを正規化する", () => {
    expect(normalizeTag(" J-POP ")).toBe("j-pop");
    expect(normalizeTag("jpop")).toBe("j-pop");
    expect(normalizeTag("ボカロ")).toBe("vocaloid");
    expect(normalizeTag(" ＃Ｓｙｎｔｈ－Ｐｏｐ ")).toBe("synth-pop");
    expect(normalizeTag("Lofi")).toBe("lofi");
    expect(normalizeTag(" R_N_B ")).toBe("r n b");
  });

  it("辞書は部分一致で単語境界を守る", () => {
    expect(lookupGenre("japanese city pop")).toEqual(lookupGenre("city pop"));
    expect(lookupGenre("poprock-ish")).toBeUndefined();
  });

  it("好みベクトルは決定的で正規化されている", () => {
    const t = track("a", "Artist", ["rock", "punk"]);
    const v = trackVector(t);
    expect(v).toHaveLength(FEATURE_DIM);
    expect(Math.hypot(...v)).toBeCloseTo(1, 6);
    expect(trackVector(t)).toEqual(v);
    expect(project3(v).every((x) => x >= -1 && x <= 1)).toBe(true);
  });

  it("次元比較も通常の trackVector と同じ経路で特徴量を作る", () => {
    const t = track("comparison", "Artist", ["deep house", "future-funk", "hip-hop/rap"]);
    expect(trackVectorForDimension(t, FEATURE_DIM)).toEqual(trackVector(t));
    expect(trackVectorForDimension(t, 64)).toHaveLength(64);
    for (const dimension of [0, -1, 1.5, NaN]) {
      expect(() => trackVectorForDimension(t, dimension)).toThrow(RangeError);
    }
  });

  it.each([
    ["lofi", "lo-fi"], ["rnb", "r&b"], ["post-rock", "post rock"], ["synth-pop", "synthpop"],
  ])("%s と %s は同じ曲ベクトルと座標を持つ", (alias, canonical) => {
    const tagged = { tags: [alias], artist: "Dummy Artist" };
    const resolved = { tags: [canonical], artist: tagged.artist };
    expect(trackVector(tagged)).toEqual(trackVector(resolved));
    expect(trackPosition(tagged)).toEqual(trackPosition(resolved));
    expect(trackVector({ ...tagged, tags: [alias, canonical] })).toEqual(trackVector(resolved));
    expect(trackPosition({ ...tagged, tags: [alias, canonical] })).toEqual(trackPosition(resolved));
    expect(tagged.tags).toEqual([alias]);
  });

  it("japanese city pop は変更前より city pop に近くなる", () => {
    const vector = (tag: string) => trackVector({ tags: [tag], artist: "" });
    // 旧実装の符号付き FNV-1a はこの二つを別の次元 (36 と 3) に置いていた。
    const oldCosine = 0;
    expect(cosine(vector("japanese city pop"), vector("city pop"))).toBeGreaterThan(oldCosine);
    expect(cosine(vector("japanese city pop"), vector("city pop"))).toBeLessThan(1);
  });

  it("deep house は jazz や classical より house に近い", () => {
    const vector = (tag: string) => trackVector({ tags: [tag], artist: "" });
    const deepHouse = vector("deep house");
    // 256 次元では deep house・house・electronic が別バケットになり、理論値 0.40 になる。
    const related = cosine(deepHouse, vector("house"));
    expect(related).toBeCloseTo(0.4, 8);
    expect(related).toBeGreaterThan(cosine(deepHouse, vector("jazz")));
    expect(related).toBeGreaterThan(cosine(deepHouse, vector("classical")));
  });

  it("tech house と house の親子類似度は、3 キーにバケット衝突がなければ重みの理論値に一致する", () => {
    const keys = ["tag:tech house", "tag:house", "tag:electronic"];
    const buckets = keys.map(key => fnv1a(key) % FEATURE_DIM);
    expect(buckets).toEqual([23, 149, 137]);
    expect(new Set(buckets).size, "tech house・house・electronic のバケットが衝突した").toBe(keys.length);
    const vector = (tag: string) => trackVector({ tags: [tag], artist: "" });
    const directWeight = 1;
    const parentWeight = 0.5;
    const length = Math.hypot(directWeight, parentWeight);
    expect(cosine(vector("tech house"), vector("house")))
      .toBeCloseTo((parentWeight * directWeight) / (length * length), 8);
  });

  it("似たジャンルは 3 次元空間でも近い", () => {
    const metal = trackPosition({ tags: ["metal"], artist: "A" });
    const hardRock = trackPosition({ tags: ["hard rock"], artist: "B" });
    const ambient = trackPosition({ tags: ["ambient"], artist: "C" });
    expect(distance3(metal, hardRock)).toBeLessThan(distance3(metal, ambient));
  });

  it("嫌いな曲は好みベクトルを逆方向に押す", () => {
    const t = track("x", "X", ["edm"]);
    const liked = tasteProfile([entry(t)]);
    const disliked = tasteProfile([{ ...entry(t, false), disliked: true }]);
    expect(cosine(liked.vector, disliked.vector)).toBeCloseTo(-1, 6);
    expect(disliked.position).toEqual([0, 0, 0]);
  });
});

describe("recommender", () => {
  const rock = [track("r1", "RockA", ["rock"]), track("r2", "RockB", ["rock", "punk"]), track("r3", "RockC", ["hard rock"])];
  const chill = [track("c1", "ChillA", ["lo-fi", "chill"]), track("c2", "ChillB", ["ambient"]), track("c3", "ChillC", ["chill"])];

  it("好みが近いピアの方が類似度が高い", () => {
    const lib = [entry(rock[0])];
    const sims = peerSimilarities(lib, [peer("rocker", rock), peer("chiller", chill)]);
    const byId = Object.fromEntries(sims.map((s) => [s.peer.id, s.sim]));
    expect(byId.rocker).toBeGreaterThan(byId.chiller);
  });

  it("推薦理由の共通タグを正規名で表示する", () => {
    const liked = track("Dummy Track A", "Dummy Artist A", ["lofi", "synth-pop"]);
    const candidate = track("Dummy Track B", "Dummy Artist B", ["lo-fi", "lofi", "synthpop"]);
    const [rec] = recommend([entry(liked)], [peer("dummy-peer", [candidate])]);
    expect(rec.reasons).toContainEqual({ type: "shared-tags", tags: ["lo-fi", "synthpop"] });
    expect(rec.track.tags).toEqual(["lo-fi", "lofi", "synthpop"]);
  });

  it("推薦理由は「/」の複合名を各部分の正規名に分けて共通タグを取る", () => {
    const liked = track("Dummy Track C", "Dummy Artist C", ["hip-hop/rap"]);
    const candidate = track("Dummy Track D", "Dummy Artist D", ["hip hop"]);
    const [rec] = recommend([entry(liked)], [peer("dummy-peer", [candidate])]);
    expect(rec.reasons).toContainEqual({ type: "shared-tags", tags: ["hip hop"] });
    const same = recommend([entry(liked)], [peer("dummy-peer", [track("Dummy Track E", "Dummy Artist E", ["hip-hop/rap"])])])[0];
    expect(same.reasons.find(reason => typeof reason !== "string" && reason.type === "shared-tags")).toEqual({ type: "shared-tags", tags: ["hip hop", "rap"] });
  });

  it("trackKeys はタグ専用の表記解決を曲名やアーティスト名に適用しない", () => {
    const t = track(" Ｓｙｎｔｈ－Ｐｏｐ (Official Music Video) ", " ＃Ｌｏｆｉ ", ["lofi"]);
    expect(trackKeys(t)).toEqual([t.id, `yt:${t.youtubeId}`, "ta:lofi|synth-pop"]);
  });

  it("自分の知らない曲だけを、好みが近い順に推薦する", () => {
    const lib = [entry(rock[0])];
    const recs = recommend(lib, [peer("rocker", rock), peer("chiller", chill)]);
    const ids = recs.map((r) => r.track.id);
    expect(ids).not.toContain(rock[0].id);
    expect(ids.slice(0, 2).sort()).toEqual([rock[1].id, rock[2].id].sort());
    expect(recs[0].likedBy).toBe(1);
    expect(recs[0].reasons[0]).toEqual({ type: "peer-likes", count: 1 });
  });

  it("複数ピアがいいねした曲が上位に来る", () => {
    const shared = track("hit", "Band", ["rock"]);
    const lib = [entry(rock[0])];
    const recs = recommend(lib, [peer("a", [rock[0], shared]), peer("b", [shared, rock[1]]), peer("c", [shared])]);
    expect(recs[0].track.id).toBe(shared.id);
    expect(recs[0].likedBy).toBe(3);
  });

  it("タイトル+アーティストで ID 体系を越えて既知曲を除外する", () => {
    const yt = track("Song (Official Music Video)", "Artist", ["pop"]);
    const sp: Track = { id: "sp:0123456789abcdefghijkl", spotifyId: "0123456789abcdefghijkl", title: "Song", artist: "Artist", tags: ["pop"] };
    expect(trackKeys(yt)).toContain("ta:artist|song");
    expect(trackKeys(sp)).toContain("ta:artist|song");
    const recs = recommend([entry(sp)], [peer("p", [yt])]);
    expect(recs).toHaveLength(0);
  });

  it("同じアーティストが連続しないように並べる", () => {
    const same = [1, 2, 3].map((i) => track(`s${i}`, "Same", ["rock"]));
    const other = track("o", "Other", ["rock"]);
    const recs = recommend([entry(rock[0])], [peer("p", [...same, other]), peer("q", same)]);
    expect(recs.slice(0, 3).map((r) => r.track.artist)).toContain("Other");
  });

  it("共有リストの重複曲で類似度が水増しされない", () => {
    const lib = rock.map((t) => entry(t));
    const once = peer("once", [rock[0], chill[0]]);
    const spam: PeerState = { ...once, id: "spam", tracks: [...Array(150)].map(() => ({ track: rock[0], rating: 1 })).concat([{ track: chill[0], rating: 1 }]) };
    const [a, b] = peerSimilarities(lib, [once, spam]);
    expect(b.sim).toBeCloseTo(a.sim, 6);
  });

  it("重複曲の識別キーを失わず、共有リストの順序で類似度が変わらない", () => {
    const spId = "0123456789abcdefghijkl";
    const mine: Track = { id: `sp:${spId}`, spotifyId: spId, title: "Song", artist: "Artist", tags: ["rock"] };
    const ytAlias = track("Song - Live Remaster", "Artist", ["rock"]);
    const ytWithSp: Track = { ...ytAlias, spotifyId: spId };
    const mk = (tracks: Track[]): PeerState => ({ ...peer("p", tracks), tracks: tracks.map((t) => ({ track: t, rating: 1 })) });
    const [a] = peerSimilarities([entry(mine)], [mk([ytAlias, ytWithSp])]);
    const [b] = peerSimilarities([entry(mine)], [mk([ytWithSp, ytAlias])]);
    expect(a.sim).toBeCloseTo(b.sim, 9);
    expect(a.sim).toBeGreaterThan(0.39);
  });

  it("好みが遠いピア 1 人だけが推した曲は CF が低く抑えられる", () => {
    const lib = [entry(rock[0])];
    // 好みベクトルは少しだけ自分と重なる (rock 1 曲 + chill 3 曲) が、共有しているのは chill の 1 曲だけ
    const far: PeerState = { ...peer("far", chill.slice(0, 1)), profile: tasteProfile([rock[0], ...chill].map((t) => entry(t))) };
    const [{ sim }] = peerSimilarities(lib, [far]);
    expect(sim).toBeGreaterThan(0);
    expect(sim).toBeLessThan(0.5);
    const lone = recommend(lib, [far]);
    const backed = recommend(lib, [peer("a", [rock[0], rock[1]]), peer("b", [rock[0], rock[1]]), peer("c", [rock[0], rock[1]])]);
    expect(lone[0].score).toBeLessThan(0.65 * 0.5);
    expect(backed[0].score).toBeGreaterThan(lone[0].score);
  });

  it("ライブラリが空でもピアの曲を推薦できる (コールドスタート)", () => {
    expect(recommend([], [peer("p", rock)])).toHaveLength(3);
  });
});

describe("protocol", () => {
  const profile = tasteProfile([entry(track("a", "b", ["rock"]))]);

  it("匿名の hello を往復でき、古い hello の名前は捨てる", () => {
    const msg = { t: "hello" as const, v: PROTOCOL_VERSION, profile, rev: 3, count: 10 };
    expect(decodeWire(encodeWire(msg))).toEqual(msg);
    expect(decodeWire(new TextEncoder().encode(encodeWire(msg)))).toEqual(msg);
    expect(decodeWire(encodeWire(msg))).not.toHaveProperty("did");
    expect(decodeWire(JSON.stringify({ ...msg, name: "旧クライアントの表示名", did: "dummy-did", didSig: "dummy-proof" }))).toEqual(msg);
  });

  it("不正なデータ・別バージョンを捨てる", () => {
    expect(PROTOCOL_VERSION).toBe(5);
    expect(decodeWire({ t: "hello", v: 4, profile, rev: 1, count: 1 })).toBeUndefined();
    expect(decodeWire({ t: "hello", v: 3, profile, rev: 1, count: 1 })).toBeUndefined();
    expect(decodeWire({ t: "hello", v: 2, profile, rev: 1, count: 1 })).toBeUndefined();
    expect(decodeWire({ t: "hello", v: 1, profile, rev: 1, count: 1 })).toBeUndefined();
    expect(decodeWire({ t: "list-req", v: 1 })).toBeUndefined();
    expect(decodeWire({ t: "list", v: 1, rev: 1, tracks: [] })).toBeUndefined();
    expect(decodeWire("not json")).toBeUndefined();
    expect(decodeWire(JSON.stringify({ t: "hello", v: 999 }))).toBeUndefined();
    expect(decodeWire(JSON.stringify({ t: "hello", v: PROTOCOL_VERSION, name: "x", profile: { vector: [1], position: [0, 0, 0] }, rev: 1, count: 1 }))).toBeUndefined();
  });

  it("sanitizeProfile は 64 次元の hello を拒否し 256 次元を受け付ける", () => {
    const hello = (length: number) => ({ t: "hello", v: PROTOCOL_VERSION,
      profile: { vector: Array<number>(length).fill(0), position: [0, 0, 0] }, rev: 1, count: 1 });
    expect(FEATURE_DIM).toBe(256);
    expect(sanitizeProfile(hello(64).profile)).toBeUndefined();
    expect(decodeWire(hello(64))).toBeUndefined();
    expect(sanitizeProfile(hello(256).profile)).toEqual(hello(256).profile);
    expect(decodeWire(hello(256))).toEqual(hello(256));
  });

  it("list の曲を検査し、不正な ID や外部画像を落とす", () => {
    const raw = {
      t: "list", v: PROTOCOL_VERSION, rev: 1,
      tracks: [
        { track: { youtubeId: "dummyVid001", title: "ok", artist: "a", tags: ["J-POP"], artwork: "https://evil.example/p.png" }, rating: 5 },
        { track: { youtubeId: "bad id", title: "ng", artist: "a", tags: [] }, rating: 1 },
        { track: { youtubeId: "dummyVid001", title: "", artist: "a", tags: [] }, rating: 1 },
      ],
    };
    const m = decodeWire(JSON.stringify(raw));
    expect(m?.t).toBe("list");
    if (m?.t !== "list") return;
    expect(m.tracks).toHaveLength(1);
    expect(m.tracks[0].rating).toBe(1);
    expect(m.tracks[0].track).toMatchObject({ id: "yt:dummyVid001", tags: ["j-pop"], artwork: undefined });
  });

  it("アートワークは公式 CDN の https のみ許可", () => {
    expect(sanitizeArtwork("https://i.ytimg.com/vi/x/hqdefault.jpg")).toBeDefined();
    expect(sanitizeArtwork("https://i.scdn.co/image/ab")).toBeDefined();
    expect(sanitizeArtwork("http://i.ytimg.com/vi/x/hqdefault.jpg")).toBeUndefined();
    expect(sanitizeArtwork("https://i.ytimg.com.evil.com/x.jpg")).toBeUndefined();
  });
});
