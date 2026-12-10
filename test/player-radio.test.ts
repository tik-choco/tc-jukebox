import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEntry, Recommendation, Track } from "../src/core/types";
import { createPlayerController, type PlayerData } from "../src/background/player";
import { activeRadio, addRadioHistory, MAX_RADIO_HISTORY, parseRadioSeed, radioCandidates } from "../src/background/radio";
import { rankRadioCandidates } from "../src/core/radio";
import { emptyFriendState } from "../src/shared/friends";
import { defaultSettings } from "../src/shared/storage";
import type { RadioState } from "../src/shared/storage";

const track = (index: number): Track => {
  const id = `dummyRad${String(index).padStart(3, "0")}`;
  return { id: `yt:${id}`, youtubeId: id, title: `track-${index}`, artist: `artist-${index}`, tags: ["rock"] };
};
const entry = (index: number): LibraryEntry => ({ track: track(index), liked: true, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 0 });
const recommendation = (index: number): Recommendation => ({ track: track(index), score: 1, likedBy: 1, reasons: [] });
const radioState = (history: string[][] = []): RadioState => ({ seed: { kind: "taste" }, startedAt: 1, history });
const consent = { version: 1, decidedAt: 1, global: "receive" as const, autoImport: false, allSites: false };

describe("ラジオの再生", () => {
  let data: PlayerData;
  let following: { playing: boolean } | undefined;
  let propose: ((action: unknown) => Promise<void>) | undefined;
  let random: () => number;
  let player: ReturnType<typeof createPlayerController>;
  const view = () => player.view({ peers: {}, onlinePeerIds: new Set(), network: "offline" });
  beforeEach(() => {
    following = undefined;
    propose = undefined;
    random = Math.random;
    data = { library: Array.from({ length: 30 }, (_, index) => entry(index)), recommendations: [],
      settings: { ...defaultSettings }, player: { queue: [], queueIndex: -1, source: "mix" } };
    const session: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: { session: { get: async () => session, set: async (patch: Record<string, unknown>) => Object.assign(session, patch) } },
      runtime: { sendMessage: vi.fn(async () => ({ ok: true })) },
      tabs: { create: vi.fn(async () => ({ id: 7 })), get: vi.fn(async () => ({ id: 7 })),
        update: vi.fn(async () => ({ id: 7 })), remove: vi.fn(async () => {}) },
    });
    player = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); },
      changed: vi.fn(), following: () => following, propose: () => propose, random: () => random() });
  });
  /** A radio queue that is already playing `index`. */
  async function radioQueue(length: number, index = 0) {
    data.player = { queue: Array.from({ length }, (_, at) => track(100 + at)), queueIndex: index, source: "radio" };
    data.radio = radioState();
    await player.command("toggle");
  }

  it("好みから始めると 10 曲を流し、最初の曲を履歴に足す", async () => {
    await player.startRadio({ kind: "taste" });
    expect(data.player).toMatchObject({ source: "radio", queueIndex: 0 });
    expect(data.player.queue).toHaveLength(10);
    expect(data.radio?.seed).toEqual({ kind: "taste" });
    expect(data.radio?.history).toEqual([expect.arrayContaining([data.player.queue[0].id])]);
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect((await view()).radio).toEqual({ seed: { kind: "taste" }, startedAt: data.radio!.startedAt });
  });
  it("曲から始めると起点の曲の後に 10 曲を並べる", async () => {
    const seed = track(5);
    await player.startRadio({ kind: "track", track: seed });
    expect(data.player.queue).toHaveLength(11);
    expect(data.player.queue[0]).toEqual(seed);
    expect(data.player.queue.slice(1).map(item => item.id)).not.toContain(seed.id);
  });
  it("候補が 5 曲未満なら開始せず、今の再生を変えない", async () => {
    data.library = data.library.slice(0, 4);
    await expect(player.startRadio({ kind: "taste" })).rejects.toMatchObject({ code: "radioNotEnoughTracks" });
    expect(data.player.source).toBe("mix");
    expect(data.radio).toBeUndefined();
    data.library = data.library.slice(0, 4).concat(entry(4));
    await player.startRadio({ kind: "taste" });
    expect(data.player.source).toBe("radio");
  });
  it("不正な起点を拒否する", async () => {
    await expect(player.startRadio({ kind: "artist", artist: " " })).rejects.toMatchObject({ code: "radioInvalidSeed" });
    await expect(player.startRadio({ kind: "nope" } as never)).rejects.toMatchObject({ code: "radioInvalidSeed" });
    await expect(player.startRadio({ kind: "preset", id: "dummy-unknown" } as never)).rejects.toMatchObject({ code: "radioInvalidSeed" });
    await expect(player.startRadio({ kind: "preset" } as never)).rejects.toMatchObject({ code: "radioInvalidSeed" });
    expect(parseRadioSeed({ kind: "preset", id: "chill", extra: 1 })).toEqual({ kind: "preset", id: "chill" });
    expect(() => parseRadioSeed({ kind: "track", track: { id: "" } })).toThrow();
  });
  it("同意がないとき、受信済みのおすすめを使わない", async () => {
    data.library = [];
    data.recommendations = Array.from({ length: 8 }, (_, index) => recommendation(index));
    await expect(player.startRadio({ kind: "taste" })).rejects.toMatchObject({ code: "radioNotEnoughTracks" });
    data.consent = { ...consent, global: "off" };
    await expect(player.startRadio({ kind: "taste" })).rejects.toMatchObject({ code: "radioNotEnoughTracks" });
    data.consent = consent;
    await player.startRadio({ kind: "taste" });
    expect(data.player.queue).toHaveLength(8);
  });
  it("外したフレンドのライブラリを使わない", async () => {
    data.library = [];
    const state = emptyFriendState();
    state.libraries["did:key:dummy-removed"] = { rev: 1, receivedAt: 1,
      tracks: Array.from({ length: 8 }, (_, index) => ({ track: track(index), liked: true, plays: 1 })) };
    data.friendState = state;
    await expect(player.startRadio({ kind: "taste" })).rejects.toMatchObject({ code: "radioNotEnoughTracks" });
    state.friends.push({ did: "did:key:dummy-removed", name: "dummy", addedAt: 1, online: false });
    await player.startRadio({ kind: "taste" });
    expect(data.player.queue).toHaveLength(8);
  });
  it("一緒に聴くで追従しているあいだは開始しない", async () => {
    following = { playing: true };
    await expect(player.startRadio({ kind: "taste" })).rejects.toMatchObject({ code: "listenHostOnly" });
    expect(data.player.source).toBe("mix");
  });

  it("残りが 2 曲以下で 10 曲足し、3 曲以上では足さない", async () => {
    await player.startRadio({ kind: "taste" });
    await player.command("select", 6);
    expect(data.player.queue).toHaveLength(10);
    await player.command("select", 7);
    expect(data.player.queue).toHaveLength(20);
    expect(data.radio?.history).toHaveLength(3);
    // The tracks still waiting are not picked again.
    const upcoming = data.player.queue.slice(7).map(item => item.id);
    expect(new Set(upcoming).size).toBe(upcoming.length);
  });
  it("ended と next が重なっても 10 曲だけ足す", async () => {
    await radioQueue(3);
    const current = data.player.queue[0];
    await Promise.all([player.command("next"), player.handleYoutube(7, { type: "yt-ended", videoId: current.youtubeId! })]);
    expect(data.player.queue).toHaveLength(13);
    expect(data.player.source).toBe("radio");
  });
  it("最後の曲のあとも止まらず、リピート「全体」でも先頭に戻らない", async () => {
    data.settings.repeat = "all";
    await radioQueue(3, 2);
    await player.handleYoutube(7, { type: "yt-ended", videoId: data.player.queue[2].youtubeId! });
    expect(data.player.queueIndex).toBe(3);
    expect(data.player.queue.length).toBeGreaterThan(3);
    expect(data.settings.repeat).toBe("all");
  });
  it("リピート「1 曲」は同じ曲を流し直す", async () => {
    data.settings.repeat = "one";
    await radioQueue(3, 2);
    const created = vi.mocked(chrome.tabs.create).mock.calls.length;
    await player.handleYoutube(7, { type: "yt-ended", videoId: data.player.queue[2].youtubeId! });
    expect(data.player.queueIndex).toBe(2);
    expect(data.player.queue).toHaveLength(3);
    expect(vi.mocked(chrome.tabs.update).mock.calls.length + vi.mocked(chrome.tabs.create).mock.calls.length).toBeGreaterThan(created);
  });
  it("選べる曲がなければ今までどおり止め、ラジオを終えて理由を知らせる", async () => {
    await radioQueue(2, 1);
    data.library = [];
    await player.command("next");
    expect(data.player).toMatchObject({ source: "mix", queueIndex: 1 });
    expect(data.player.queue).toHaveLength(2);
    expect(data.radio).toBeUndefined();
    const state = await view();
    expect(state.playing).toBe(false);
    expect(state.radio).toBeUndefined();
    expect(state.radioEnded).toEqual({ reason: "exhausted", at: expect.any(Number) });
  });
  it("追従中は補充しない", async () => {
    await radioQueue(3);
    following = { playing: true };
    await player.handleYoutube(7, { type: "yt-ended", videoId: data.player.queue[0].youtubeId! });
    expect(data.player.queue).toHaveLength(3);
  });
  it("シャッフル中の補充で queueOrder に続きの順位を足す", async () => {
    data.settings.shuffled = true;
    await radioQueue(3);
    data.player.queueOrder = [2, 0, 1];
    await player.command("next");
    expect(data.player.queue).toHaveLength(13);
    expect(data.player.queueOrder).toEqual([2, 0, 1, ...Array.from({ length: 10 }, (_, index) => 3 + index)]);
  });

  it.each([
    ["play()", () => player.play("library")],
    ["フレンドの曲", () => player.playFriendTrack(track(200))],
    ["1 曲だけの再生", () => player.playLocalTrack({ id: `ai:${"a".repeat(64)}`, localAudioId: `ai:${"a".repeat(64)}`, title: "ai", artist: "", tags: [] })],
  ])("%s でラジオが消える", async (_name, replace) => {
    await player.startRadio({ kind: "taste" });
    expect(data.radio).toBeDefined();
    await replace();
    expect(data.player.source).not.toBe("radio");
    expect(data.radio).toBeUndefined();
  });
  it("キューの編集ではラジオを続け、消去で終える", async () => {
    await player.startRadio({ kind: "taste" });
    let { revision } = await player.queue({ type: "queue-state" });
    await player.queue({ type: "queue-add", tracks: [track(300)] });
    ({ revision } = await player.queue({ type: "queue-state" }));
    await player.queue({ type: "queue-move", from: 1, to: 2, revision });
    ({ revision } = await player.queue({ type: "queue-state" }));
    await player.queue({ type: "queue-remove", index: 3, revision });
    expect(data.player.source).toBe("radio");
    expect(data.radio).toBeDefined();
    ({ revision } = await player.queue({ type: "queue-state" }));
    await player.queue({ type: "queue-clear", revision });
    expect(data.player).toMatchObject({ source: "mix", queueIndex: 0 });
    expect(data.radio).toBeUndefined();
  });
  it("キューを減らして残りが 2 曲以下になったら補充する", async () => {
    await radioQueue(4);
    const { revision } = await player.queue({ type: "queue-state" });
    const result = await player.queue({ type: "queue-remove", index: 3, revision });
    expect(data.player.queue).toHaveLength(13);
    expect(result.queue).toHaveLength(13);
  });
  it("キューを削除して空になったらラジオを終える", async () => {
    await radioQueue(1);
    const { revision } = await player.queue({ type: "queue-state" });
    await player.queue({ type: "queue-remove", index: 0, revision });
    expect(data.player).toMatchObject({ queue: [], source: "mix" });
    expect(data.radio).toBeUndefined();
  });
  it("AI 曲の削除でキューが空になったらラジオを終える", async () => {
    const id = `ai:${"b".repeat(64)}`;
    data.player = { queue: [{ id, localAudioId: id, title: "ai", artist: "", tags: [] }], queueIndex: 0, source: "radio" };
    data.radio = radioState();
    await player.removeLocalTrack(id);
    expect(data.player).toMatchObject({ queue: [], source: "mix" });
    expect(data.radio).toBeUndefined();
  });
  it("今の曲を削除して次の曲へ移ったら、その曲を履歴に足す", async () => {
    await radioQueue(15);
    const { revision } = await player.queue({ type: "queue-state" });
    await player.queue({ type: "queue-remove", index: 0, revision });
    expect(data.player.queueIndex).toBe(0);
    expect(data.radio?.history).toEqual([expect.arrayContaining([data.player.queue[0].id])]);
  });
  it("補充に失敗しても次の曲へ進む", async () => {
    await radioQueue(3);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const random = vi.spyOn(Math, "random").mockImplementation(() => { throw new Error("dummy failure"); });
    await player.command("next");
    expect(data.player.queueIndex).toBe(1);
    expect(data.player.queue).toHaveLength(3);
    expect(warn).toHaveBeenCalledWith("Could not refill the TC Jukebox radio.");
    random.mockRestore();
    warn.mockRestore();
  });
  it("一緒に聴くの提案曲は、上限で先頭が落ちても今の曲の次に入れて選ぶ", async () => {
    data.player = { queue: Array.from({ length: 500 }, (_, at) => ({ ...track(100), id: `yt:dummy-${at}` })), queueIndex: 497, source: "radio" };
    data.radio = radioState();
    await player.command("toggle");
    const proposed = track(400);
    await player.applyProposal({ cmd: "track", track: proposed });
    expect(data.player.queue).toHaveLength(500);
    expect(data.player.source).toBe("radio");
    expect(data.player.queue[data.player.queueIndex]).toEqual(proposed);
    expect(data.player.queue[data.player.queueIndex - 1].id).toBe("yt:dummy-497");
  });
  it("Service Worker の再起動後も保存から読み戻して補充を続ける", async () => {
    await player.startRadio({ kind: "taste" });
    const restarted = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); },
      changed: vi.fn(), following: () => following });
    await restarted.initialize();
    await restarted.command("select", 7);
    expect(data.player.source).toBe("radio");
    expect(data.player.queue).toHaveLength(20);
    expect(data.radio?.history).toHaveLength(2);
  });
  it("radio 以外へ差し替えたら終わった理由を消す", async () => {
    await radioQueue(2, 1);
    data.library = [];
    await player.command("next");
    expect((await view()).radioEnded).toBeDefined();
    data.library = [entry(1)];
    await player.play("library");
    expect((await view()).radioEnded).toBeUndefined();
  });
  it("ラジオ中に気分のプリセットを再生するとラジオを止める", async () => {
    await player.startRadio({ kind: "taste" });
    data.library.slice(0, 3).forEach(item => { item.track.tags = ["metal"]; });
    await player.play("mood:workout");
    expect(data.player.source).toBe("mood:workout");
    expect(activeRadio(data)).toBeUndefined();
    expect((await view()).radio).toBeUndefined();
  });
  it("追従中に気分のプリセットを再生すると、今までどおりホストへ曲を提案する", async () => {
    await radioQueue(5);
    data.library.forEach(item => { item.track.tags = ["ambient"]; });
    data.library[4].track.tags = ["metal"];
    following = { playing: true };
    propose = vi.fn(async () => {});
    await player.play("mood:workout");
    expect(propose).toHaveBeenCalledWith({ cmd: "track", track: data.library[4].track });
    expect(data.player.source).toBe("radio");
  });
  it("気分のプリセットは再生のたびに選び直し、50 曲までにする", async () => {
    data.library = Array.from({ length: 60 }, (_, index) => entry(index));
    data.library.forEach(item => { item.track.tags = ["metal"]; });
    random = () => 0;
    await player.play("mood:workout");
    const first = data.player.queue.map(item => item.id);
    random = () => 0.999;
    await player.play("mood:workout");
    const second = data.player.queue.map(item => item.id);
    expect(first).toHaveLength(50);
    expect(second).toHaveLength(50);
    expect(second).not.toEqual(first);
    const ids = new Set(data.library.map(item => item.track.id));
    expect([...first, ...second].every(id => ids.has(id))).toBe(true);
  });
  it("知らない気分のプリセットは専用の理由で止め、今の再生を変えない", async () => {
    await expect(player.play("mood:nope" as never)).rejects.toMatchObject({ code: "moodPresetsNotFound" });
    expect(data.player.source).toBe("mix");
  });
  it("気分のプリセットから始めると、軸の範囲に入る曲だけを流し、プリセット名で表示する", async () => {
    data.library.forEach((item, index) => { item.track.tags = index < 6 ? ["metal"] : index < 12 ? [] : ["ambient"]; });
    await player.startRadio({ kind: "preset", id: "workout" });
    expect(data.radio?.seed).toEqual({ kind: "preset", id: "workout" });
    const allowed = new Set(data.library.slice(0, 6).map(item => item.track.id));
    expect(data.player.queue.length).toBeGreaterThan(0);
    expect(data.player.queue.every(item => allowed.has(item.id))).toBe(true);
    const state = await view();
    expect(state.sourceName).toBe("運動のラジオ");
    expect(state.radio).toEqual({ seed: { kind: "preset", id: "workout" }, startedAt: data.radio!.startedAt });
  });
  it("気分のプリセットのラジオは補充しても範囲内の曲だけを足す", async () => {
    data.library.forEach((item, index) => { item.track.tags = index < 6 ? ["metal"] : ["ambient"]; });
    await player.startRadio({ kind: "preset", id: "workout" });
    for (let step = 0; step < 12; step++) await player.command("next");
    const allowed = new Set(data.library.slice(0, 6).map(item => item.track.id));
    expect(data.player.queue.length).toBeGreaterThan(10);
    expect(data.player.queue.every(item => allowed.has(item.id))).toBe(true);
  });
  it("好みでない曲は、フレンドが範囲内のタグで持っていても流さない", async () => {
    data.library.forEach((item, index) => { item.track.tags = index < 6 ? ["metal"] : ["ambient"]; });
    data.library[0].disliked = true;
    const state = emptyFriendState();
    state.friends.push({ did: "did:key:dummy-a", name: "a", addedAt: 1, online: true });
    state.libraries["did:key:dummy-a"] = { rev: 1, receivedAt: 1, tracks: [{ track: { ...track(0), tags: ["metal"] }, liked: true, plays: 1 }] };
    data.friendState = state;
    for (let attempt = 0; attempt < 5; attempt++) {
      await player.startRadio({ kind: "preset", id: "workout" });
      expect(data.player.queue.map(item => item.id)).not.toContain(track(0).id);
    }
  });
  it("ライブラリが空でも、同意したおすすめとフレンドで足りればプリセットのラジオを始める", async () => {
    data.library = [];
    data.consent = { ...consent, global: "share" };
    data.recommendations = [100, 101, 102].map(index => ({ ...recommendation(index), track: { ...track(index), tags: ["metal"] } }))
      .concat([{ ...recommendation(103), track: { ...track(103), tags: ["ambient"] } }]);
    const state = emptyFriendState();
    state.friends.push({ did: "did:key:dummy-a", name: "a", addedAt: 1, online: true });
    state.libraries["did:key:dummy-a"] = { rev: 1, receivedAt: 1, tracks: [104, 105].map(index => ({ track: { ...track(index), tags: ["metal"] }, liked: true, plays: 1 }))
      .concat([{ track: { ...track(106), tags: [] }, liked: true, plays: 1 }]) };
    data.friendState = state;
    await player.startRadio({ kind: "preset", id: "workout" });
    expect(data.player.source).toBe("radio");
    expect(new Set(data.player.queue.map(item => item.id))).toEqual(new Set([100, 101, 102, 104, 105].map(index => track(index).id)));
    data.friendState = emptyFriendState();
    await expect(player.startRadio({ kind: "preset", id: "workout" })).rejects.toMatchObject({ code: "radioNotEnoughTracks" });
  });
  it("気分のプリセットに当てはまる曲が 5 曲未満なら開始しない", async () => {
    data.library.forEach((item, index) => { item.track.tags = index < 4 ? ["metal"] : ["ambient"]; });
    await expect(player.startRadio({ kind: "preset", id: "workout" })).rejects.toMatchObject({ code: "radioNotEnoughTracks" });
    expect(data.player.source).toBe("mix");
    expect(data.radio).toBeUndefined();
  });
  it("気分のプリセットのラジオも、選べる曲がなくなれば終える", async () => {
    data.player = { queue: [track(100), track(101)], queueIndex: 1, source: "radio" };
    data.radio = { seed: { kind: "preset", id: "workout" }, startedAt: 1, history: [] };
    await player.command("toggle");
    data.library.forEach(item => { item.track.tags = ["ambient"]; });
    await player.command("next");
    expect(data.radio).toBeUndefined();
    expect((await view()).radioEnded).toEqual({ reason: "exhausted", at: expect.any(Number) });
  });
  it("保存されたラジオの知らない種類やプリセットは、ラジオでないものとして扱う", async () => {
    data.player = { queue: [track(1), track(2)], queueIndex: 0, source: "radio" };
    data.radio = { seed: { kind: "preset", id: "dummy-newer" } as never, startedAt: 1, history: [] };
    expect(activeRadio(data)).toBeUndefined();
    expect((await view()).radio).toBeUndefined();
    data.radio = { seed: { kind: "dummy-newer" } as never, startedAt: 1, history: [] };
    expect(activeRadio(data)).toBeUndefined();
    await player.command("next");
    expect(data.player.queue).toHaveLength(2);
  });
  it("追従中は気分のプリセットのラジオも開始しない", async () => {
    following = { playing: true };
    await expect(player.startRadio({ kind: "preset", id: "workout" })).rejects.toMatchObject({ code: "listenHostOnly" });
  });
  it("停止するとソースを mix に戻し、キューと再生を残す", async () => {
    await player.startRadio({ kind: "taste" });
    const queue = data.player.queue;
    await player.stopRadio();
    expect(data.player).toMatchObject({ source: "mix", queueIndex: 0, queue });
    expect(data.radio).toBeUndefined();
    expect(vi.mocked(chrome.tabs.remove)).not.toHaveBeenCalled();
  });
  it("キューが空でソースが radio のとき play(\"radio\") を呼ばない", async () => {
    data.player = { queue: [], queueIndex: -1, source: "radio" };
    data.radio = radioState();
    const play = vi.spyOn(player, "play");
    await player.command("toggle");
    expect(play).toHaveBeenCalledWith("mix");
    expect(data.player.source).toBe("mix");
    expect(data.radio).toBeUndefined();
  });
  it("ソースが radio でなければ残った状態を無効とみなす", async () => {
    data.player = { queue: [track(1), track(2)], queueIndex: 1, source: "library" };
    data.radio = radioState();
    expect(activeRadio(data)).toBeUndefined();
    expect((await view()).radio).toBeUndefined();
    await player.command("next");
    expect(data.player.queue).toHaveLength(2);
  });
});

describe("ラジオの候補と履歴", () => {
  it("同意と今のフレンドだけで候補を絞る", () => {
    const state = emptyFriendState();
    state.friends.push({ did: "did:key:dummy-a", name: "a", addedAt: 1, online: true });
    state.libraries["did:key:dummy-a"] = { rev: 1, receivedAt: 1, tracks: [{ track: track(1), liked: true, plays: 1 }] };
    state.libraries["did:key:dummy-b"] = { rev: 1, receivedAt: 1, tracks: [{ track: track(2), liked: true, plays: 1 }] };
    const base = { library: [], recommendations: [recommendation(3)], player: { queue: [], queueIndex: -1, source: "mix" as const }, friendState: state };
    expect(radioCandidates(base)).toEqual({ library: [], recommendations: [], friends: [{ tracks: state.libraries["did:key:dummy-a"].tracks }] });
    expect(radioCandidates({ ...base, consent: { ...consent, global: "share" } }).recommendations).toHaveLength(1);
  });
  it("気分のプリセットでは、位置が軸の範囲に入る候補だけを選び、ライブラリの判定と好みでない曲の除外を優先する", () => {
    const tagged = (index: number, tags: string[]) => ({ ...track(index), tags });
    const state = emptyFriendState();
    state.friends.push({ did: "did:key:dummy-a", name: "a", addedAt: 1, online: true });
    // Friend copies of library tracks 5 (disliked) and 6 (out of range) are tagged in range, yet must not be picked.
    state.libraries["did:key:dummy-a"] = { rev: 1, receivedAt: 1, tracks: [
      { track: tagged(1, ["metal"]), liked: true, plays: 1 }, { track: tagged(2, ["ambient"]), liked: true, plays: 1 },
      { track: tagged(5, ["metal"]), liked: true, plays: 1 }, { track: tagged(6, ["metal"]), liked: true, plays: 1 }] };
    const library = [{ ...entry(3), track: tagged(3, ["metal"]) }, { ...entry(4), track: tagged(4, []) },
      { ...entry(5), track: tagged(5, ["metal"]), disliked: true }, { ...entry(6), track: tagged(6, ["ambient"]) },
      { ...entry(9), track: tagged(9, ["ambient", "rock"]) }];
    const recommendations = [{ ...recommendation(7), track: tagged(7, ["metal"]) }, { ...recommendation(8), track: tagged(8, ["unknown-dummy-tag"]) }];
    const data = { library, recommendations, consent: { ...consent, global: "share" as const }, friendState: state,
      player: { queue: [], queueIndex: -1, source: "mix" as const } };
    const seed = { kind: "preset" as const, id: "workout" as const };
    const ranked = rankRadioCandidates({ seed, ...radioCandidates(data, seed) });
    expect(ranked.map(item => item.track.id).sort()).toEqual([track(1).id, track(3).id, track(7).id]);
    // Ranked by the same taste as the taste radio, computed from the whole library.
    const taste = new Map(rankRadioCandidates({ seed: { kind: "taste" }, ...radioCandidates(data) }).map(item => [item.track.id, item.score]));
    for (const item of ranked) expect(item.score).toBe(taste.get(item.track.id));
    expect(radioCandidates(data, { kind: "taste" })).toEqual(radioCandidates(data));
  });
  it("重複を足さず、500 曲を超えたら古い方を落とす", () => {
    expect(addRadioHistory([["a", "b"]], ["b", "c"])).toBeUndefined();
    const full = Array.from({ length: MAX_RADIO_HISTORY }, (_, index) => [`key-${index}`]);
    const next = addRadioHistory(full, ["new"])!;
    expect(next).toHaveLength(MAX_RADIO_HISTORY);
    expect(next[0]).toEqual(["key-1"]);
    expect(next.at(-1)).toEqual(["new"]);
  });
});
