import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEntry, PeerState, Track } from "../src/core/types";
import { buildMixQueue, buildQueue, createPlayerController, createPlayerView, isSkip } from "../src/background/player";
import { defaultSettings } from "../src/shared/storage";
import type { PlayerData, YoutubeState } from "../src/background/player";

const track = (name: string, youtubeId = "abcdefghijk"): Track => ({ id: `yt:${name}`, title: name, artist: name, youtubeId, tags: [] });
const entry = (name: string): LibraryEntry => ({ track: track(name), liked: true, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 0 });
const recommended = (name: string) => ({ track: track(name), score: 1, likedBy: 1, reasons: [] });

describe("再生の純粋関数", () => {
  it("いいね曲2曲ごとにおすすめを挟み、残りもキューに入れる", () => {
    const library = ["a", "b", "c", "d", "e"].map(entry);
    library.forEach((item, i) => { item.track.youtubeId = `video00000${i}`; });
    const recommendations = [recommended("r"), recommended("s"), recommended("t")];
    recommendations.forEach((item, i) => { item.track.youtubeId = `other00000${i}`; });
    expect(buildMixQueue(library, recommendations).map(item => item.title)).toEqual(["a", "b", "r", "c", "d", "s", "e", "t"]);
  });
  it("嫌いな曲を除外し、同一のYouTube曲を重複させない", () => {
    const a = entry("a");
    const b = entry("b"); b.disliked = true;
    expect(buildMixQueue([a, b], [recommended("duplicate")])).toEqual([a.track]);
    expect(buildQueue("library", [a, b], [])).toEqual([a.track, b.track]);
  });
  it("ライブラリが空でもおすすめを再生できる", () => {
    expect(buildMixQueue([], [recommended("r")])).toHaveLength(1);
  });
  it("保存ミックスの曲を保存順で読み、ライブラリやフレンドがなくても保持する", () => {
    const first = track("first");
    const second = { ...track("second"), youtubeId: undefined };
    const saved = { mixes: [{ id: "dummy-mix", name: "ミックス", trackKeys: ["second", "missing", "first"] }], mixTracks: { "dummy-mix": { tracks: { first, second } } } };
    expect(buildQueue("mix:dummy-mix", [], [], saved)).toEqual([second, first]);
    expect(buildQueue("mix:removed", [], [], saved)).toEqual([]);
  });
  it("気分のプリセットをその場で解決し、保存せずに名前を出す", () => {
    const metal = { ...entry("metal"), track: { ...track("metal"), tags: ["metal"] } };
    const ambient = { ...entry("ambient"), track: { ...track("ambient"), tags: ["ambient"] } };
    const disliked = { ...entry("disliked"), disliked: true, track: { ...track("disliked"), tags: ["metal"] } };
    expect(buildQueue("mood:workout", [metal, ambient, disliked], [])).toEqual([metal.track]);
    expect(buildQueue("mood:chill", [metal, ambient], [])).toEqual([ambient.track]);
    expect(buildQueue("mood:unknown" as never, [metal, ambient], [])).toEqual([]);
    const data: PlayerData = { library: [metal], recommendations: [], settings: defaultSettings, player: { queue: [metal.track], queueIndex: 0, source: "mood:workout" } };
    const view = createPlayerView(data, { playing: true, position: 0, duration: 0, needsGesture: false }, {}, new Set(), "online");
    expect(view.sourceName).toBe("運動");
    expect(view.playlistSource).toBe(true);
  });
  it("80%ちょうどからスキップに数えず、不明な長さは加算しない", () => {
    expect(isSkip(79.99, 100)).toBe(true);
    expect(isSkip(80, 100)).toBe(false);
    expect(isSkip(0, 0)).toBe(false);
    expect(isSkip(1, Infinity)).toBe(false);
  });
  it("近くの接続中ピアとキャッシュのいいね数をビューへ反映する", () => {
    const current = entry("current");
    const data: PlayerData = { library: [current], recommendations: [], settings: { ...defaultSettings, shareByDefault: false }, player: { queue: [current.track], queueIndex: 0, source: "mix" } };
    const peer: PeerState = { id: "p", name: "ピア", profile: { vector: [], position: [0, 0, 0] }, tracks: [{ track: current.track, rating: 1 }], nearby: true, lastSeen: 0 };
    const view = createPlayerView(data, { playing: true, position: 5, duration: 10, needsGesture: false }, { p: peer }, new Set(["p"]), "online");
    expect(view.current).toEqual({ track: current.track, liked: true, likedBy: 1 });
    expect(view.nearbyPeers).toBe(1);
    expect(createPlayerView(data, { playing: false, position: 0, duration: 0, needsGesture: false }, { p: peer }, new Set(), "offline").nearbyPeers).toBe(0);
  });
});

describe("再生タブと再生履歴", () => {
  let data: PlayerData;
  let session: Record<string, unknown>;
  const postMessage = vi.fn();
  beforeEach(() => {
    session = {};
    data = { library: [entry("a"), entry("b")], recommendations: [], settings: { ...defaultSettings }, player: { queue: [], queueIndex: -1, source: "mix" } };
    data.library[1].track.youtubeId = "lmnopqrstuv";
    postMessage.mockReset();
    vi.stubGlobal("chrome", {
      storage: { session: { get: vi.fn(async () => session), set: vi.fn(async (patch: Record<string, unknown>) => { Object.assign(session, patch); }) } },
      tabs: { remove: vi.fn(async () => undefined), create: vi.fn(async () => ({ id: 7 })), update: vi.fn(async () => ({ id: 7 })), get: vi.fn(async () => ({ id: 7 })) },
    });
  });
  function setup() {
    return createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); }, changed: vi.fn() });
  }
  it("prompts for a link for a song in a saved mix", async () => {
    const pending: Track = { id: "dummy-pending", title: "曲", artist: "歌手", tags: [] };
    data.mixes = [{ id: "dummy-mix", name: "テストミックス", trackKeys: ["pending", "next"] }];
    data.mixTracks = { "dummy-mix": { tracks: { pending, next: data.library[1].track } } };
    data.library = [];
    const controller = setup();
    await controller.play("mix:dummy-mix");
    expect(data.player).toMatchObject({ source: "mix:dummy-mix", queueIndex: 0, queue: [pending, data.mixTracks["dummy-mix"].tracks.next] });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect((await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "online" })).sourceName).toBe("テストミックス");
    await expect(controller.retryWithYouTubeLink(pending.id, "https://youtu.be/dummyvideo1")).resolves.toEqual({ ok: true });
    expect(data.player.queue[0].youtubeId).toBe("dummyvideo1");
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "dummyvideo1" });
    expect(data.player.queueIndex).toBe(1);
    expect(data.player.source).toBe("mix:dummy-mix");
  });
  const state = (videoId = "abcdefghijk", currentTime = 10): YoutubeState => ({ type: "yt-state", videoId, currentTime, duration: 100, paused: false, ended: false, meta: { title: "曲", channel: "歌手", keywords: [] } });
  it("所有タブ以外や古い動画の状態を無視する", async () => {
    const controller = setup();
    await controller.play("library");
    await controller.handleYoutube(99, state());
    await controller.handleYoutube(7, state("wrongwrongw"));
    const view = await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "online" });
    expect(view.position).toBe(0);
    expect(session.playerTabId).toBe(7);
  });
  it("異なる動画IDの重複を統合し、再生中のキュー位置と動画を維持する", async () => {
    const controller = setup();
    await controller.play("library", 1);
    await controller.handleYoutube(7, state("lmnopqrstuv", 40));
    const originals = data.library.map(item => item.track);
    const canonical = { ...originals[0], title: "正式な曲名" };
    const library = [{ ...data.library[0], track: canonical }];
    await controller.updateLibraryTrack(library, originals[0], canonical, [originals[1]]);
    expect(data.player.queue).toEqual([canonical, canonical]);
    expect(data.player.queueIndex).toBe(1);
    expect(chrome.tabs.update).not.toHaveBeenCalled();
    expect(session.playbackVideoId).toBe("lmnopqrstuv");
    expect((await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "online" })).current?.track).toEqual(canonical);
    await controller.handleYoutube(7, state("lmnopqrstuv", 90));
    expect((await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "online" })).position).toBe(90);
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "abcdefghijk" });
    expect(data.library[0].plays).toBe(0);
    const restored = setup();
    await restored.initialize();
    await restored.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    await restored.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    expect(data.library).toHaveLength(1);
    expect(data.library[0].plays).toBe(1);
  });
  it("plays an existing video when the selected song is merged into a matching library entry", async () => {
    data.library[1].track = { id: "sp:pending", title: "仮の曲名", artist: "歌手", tags: [] };
    const controller = setup();
    await controller.play("library", 1);
    const pending = data.library[1].track;
    const canonical = data.library[0].track;
    await controller.updateLibraryTrack([data.library[0]], pending, canonical);
    expect(data.player.queue).toEqual([canonical, canonical]);
    expect(data.player.queueIndex).toBe(1);
    expect(chrome.tabs.create).toHaveBeenLastCalledWith(expect.objectContaining({ url: "https://www.youtube.com/watch?v=abcdefghijk" }));
    expect(session.playbackVideoId).toBe("abcdefghijk");
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "abcdefghijk" });
    expect(data.library[0].plays).toBe(1);
  });
  it("keeps the paste-link prompt when a song without a video ID is merged", async () => {
    const pending = { id: "ext:pending", title: "仮の曲名", artist: "歌手", tags: [] };
    const canonical = { ...pending, id: "ext:canonical", title: "正式な曲名" };
    data.library[0].track = canonical;
    data.library[1].track = pending;
    const controller = setup();
    await controller.play("library", 1);
    await controller.updateLibraryTrack([data.library[0]], pending, canonical, [canonical]);
    expect(chrome.tabs.update).not.toHaveBeenCalled();
    expect(session.playback).toMatchObject({ unresolvedTrackId: canonical.id });
    await expect(controller.retryWithYouTubeLink(canonical.id, "https://youtu.be/abcdefghijk")).resolves.toEqual({ ok: true });
    expect(data.player.queue[data.player.queueIndex].youtubeId).toBe("abcdefghijk");
    expect(data.library[0].userYouTubeId).toBe("abcdefghijk");
  });
  it("手動で次へ進むと80%未満の曲にスキップを記録する", async () => {
    const controller = setup();
    await controller.play("library");
    await controller.handleYoutube(7, state());
    await controller.command("next");
    expect(data.library[0].skips).toBe(1);
    expect(data.player.queueIndex).toBe(1);
  });
  it("終了時に再生回数を一度記録して次のURLへ遷移する", async () => {
    const controller = setup();
    await controller.play("library");
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "abcdefghijk" });
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "abcdefghijk" });
    expect(data.library[0].plays).toBe(1);
    expect(chrome.tabs.update).toHaveBeenLastCalledWith(7, { url: "https://www.youtube.com/watch?v=lmnopqrstuv", pinned: true });
  });
  it("最後の曲の終了が重複しても再生回数を増やさない", async () => {
    const controller = setup();
    await controller.play("library", 1);
    controller.connectYoutube({ sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port);
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    expect(data.library[1].plays).toBe(1);
  });
  it("counts the listening log exactly where the play count increases, never for a skip", async () => {
    const playCounted = vi.fn();
    const controller = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); }, changed: vi.fn(), playCounted });
    await controller.play("library");
    controller.connectYoutube({ sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port);
    await controller.handleYoutube(7, state());
    await controller.command("next");
    expect(data.library[0]).toMatchObject({ plays: 0, skips: 1 });
    expect(playCounted).not.toHaveBeenCalled();
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    expect(data.library[1].plays).toBe(1);
    expect(playCounted).toHaveBeenCalledExactlyOnceWith(data.library[1].track);
  });
  it("keeps playing and counting plays when the listening log throws", async () => {
    const controller = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); }, changed: vi.fn(),
      playCounted: () => { throw new Error("log failed"); } });
    await controller.play("library", 1);
    controller.connectYoutube({ sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port);
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    expect(data.library[1].plays).toBe(1);
  });
  it("完走後に YouTube 側で同じ曲を頭から再生し直しても次の完走を記録する", async () => {
    const controller = setup();
    await controller.play("library", 1);
    controller.connectYoutube({ sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port);
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    const meta = { title: "", channel: "", keywords: [] };
    await controller.handleYoutube(7, { type: "yt-state", videoId: "lmnopqrstuv", currentTime: 1, duration: 200, paused: false, ended: false, meta });
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    expect(data.library[1].plays).toBe(2);
  });
  it("最後の曲を再度開始すると次の完走も記録する", async () => {
    const controller = setup();
    await controller.play("library", 1);
    controller.connectYoutube({ sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port);
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    await controller.command("toggle");
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    expect(data.library[1].plays).toBe(2);
    expect(data.player.queueIndex).toBe(1);
    expect(chrome.tabs.update).toHaveBeenLastCalledWith(7, { url: "https://www.youtube.com/watch?v=lmnopqrstuv", pinned: true });
  });
  it("広告中は直前の曲の再生状態を保持し、終了も記録しない", async () => {
    const controller = setup();
    await controller.play("library");
    await controller.handleYoutube(7, state());
    const before = await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "online" });
    await controller.handleYoutube(7, { ...state(), ad: true, currentTime: 30, duration: 30, paused: true, ended: true });
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "abcdefghijk", ad: true });
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "abcdefghijk" });
    expect(await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "online" })).toEqual(before);
    expect(data.library[0].plays).toBe(0);
    expect(data.player.queueIndex).toBe(0);
    await controller.handleYoutube(7, { ...state(), currentTime: 98.5 });
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "abcdefghijk" });
    expect(data.library[0].plays).toBe(1);
  });
  it("再生Portが切れると停止状態にし、操作で現在の曲を開き直す", async () => {
    const controller = setup();
    await controller.play("library", 1);
    let disconnect: () => void = () => {};
    controller.connectYoutube({ sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: (listener: () => void) => { disconnect = listener; } } } as unknown as chrome.runtime.Port);
    await controller.handleYoutube(7, state("lmnopqrstuv"));
    disconnect();
    expect((await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "online" })).playing).toBe(false);
    await controller.command("toggle");
    expect(chrome.tabs.update).toHaveBeenLastCalledWith(7, { url: "https://www.youtube.com/watch?v=lmnopqrstuv", pinned: true });
    expect(data.player.queueIndex).toBe(1);
  });
  it("Portなしのシークは再接続後の対象曲のメタデータを待って一度だけ送る", async () => {
    const controller = setup();
    await controller.play("library", 1);
    await controller.handleYoutube(7, state("lmnopqrstuv"));
    await controller.command("seek", 40);
    expect(chrome.tabs.update).toHaveBeenLastCalledWith(7, { url: "https://www.youtube.com/watch?v=lmnopqrstuv", pinned: true });
    controller.connectYoutube({ sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port);
    await controller.handleYoutube(7, state("abcdefghijk"));
    await controller.handleYoutube(7, { ...state("lmnopqrstuv"), ad: true });
    await controller.handleYoutube(7, { ...state("lmnopqrstuv"), duration: 0 });
    expect(postMessage.mock.calls.some(([message]) => message.cmd === "seek")).toBe(false);
    await controller.handleYoutube(7, state("lmnopqrstuv"));
    expect(postMessage).toHaveBeenLastCalledWith({ type: "yt-cmd", cmd: "seek", value: 40 });
    await controller.handleYoutube(7, state("lmnopqrstuv"));
    expect(postMessage.mock.calls.filter(([message]) => message.cmd === "seek")).toHaveLength(1);
  });
  it("SW再起動後も完走済み世代の終了を重複加算せず、再再生を記録する", async () => {
    const controller = setup();
    await controller.play("library", 1);
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    const restored = setup();
    await restored.initialize();
    await restored.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    expect(data.library[1].plays).toBe(1);
    await restored.command("toggle");
    await restored.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" });
    expect(data.library[1].plays).toBe(2);
  });
  it("再生世代を切り替えたら古いPortの終了を無視し、再接続を促す", async () => {
    const controller = setup();
    await controller.play("library", 1);
    const oldPort = { sender: { tab: { id: 7 } }, postMessage, disconnect: vi.fn(), onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port;
    controller.connectYoutube(oldPort);
    await controller.play("library", 1);
    expect(oldPort.disconnect).toHaveBeenCalledOnce();
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" }, oldPort);
    expect(data.library[1].plays).toBe(0);
    const newPort = { sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port;
    controller.connectYoutube(newPort);
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "lmnopqrstuv" }, newPort);
    expect(data.library[1].plays).toBe(1);
  });
  it("再生タブの削除とYouTube外への離脱を保存し、同じ曲の新しいタブを作る", async () => {
    const controller = setup();
    await controller.play("library", 1);
    await controller.tabUpdated(7, "https://music.youtube.com/watch?v=lmnopqrstuv");
    expect(controller.tabId).toBe(7);
    await controller.tabUpdated(99, "https://example.com");
    expect(controller.tabId).toBe(7);
    await controller.tabUpdated(7, "https://youtube.com.example.com");
    expect(controller.tabId).toBeUndefined();
    expect(session.playerTabId).toBeNull();
    await controller.command("toggle");
    expect(chrome.tabs.create).toHaveBeenLastCalledWith({ url: "https://www.youtube.com/watch?v=lmnopqrstuv", active: false, pinned: true });
    await controller.tabRemoved(7);
    expect(controller.tabId).toBeUndefined();
    await controller.command("seek", 0);
    expect(chrome.tabs.create).toHaveBeenCalledTimes(3);
  });
  it("おすすめ完走をライブラリへ追加する", async () => {
    data.library = [];
    data.recommendations = [recommended("r")];
    const controller = setup();
    await controller.play("recommendations");
    await controller.handleYoutube(7, { type: "yt-ended", videoId: "abcdefghijk" });
    expect(data.library[0]).toMatchObject({ plays: 1, liked: false, shared: false });
  });
  it("5秒以上の前へ操作は頭出しし、自動再生拒否はジェスチャーの案内へ反映する", async () => {
    const controller = setup();
    await controller.play("library");
    controller.connectYoutube({ sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port);
    await controller.handleYoutube(7, state());
    await controller.command("prev");
    expect(postMessage).toHaveBeenLastCalledWith({ type: "yt-cmd", cmd: "seek", value: 0 });
    await controller.handleYoutube(7, { type: "yt-blocked" });
    expect(chrome.tabs.update).not.toHaveBeenCalledWith(7, { active: true });
    expect((await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "online" })).needsGesture).toBe(true);
    await controller.reset();
    expect(session.playerTabId).toBeNull();
  });
  it("restores a pending search as a paste-link prompt without changing the selected song", async () => {
    data.library[0].track = { id: "sp:pending", title: "曲", artist: "歌手", tags: [] };
    data.player = { queue: data.library.map(item => item.track), queueIndex: 0, source: "library" };
    session = { playerTabId: 7, resolvingTrackId: "sp:pending", playerWantsPlay: true };
    const controller = setup();
    await controller.initialize();
    expect(await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "offline" }))
      .toMatchObject({ queueIndex: 0, videoLookupFailed: true, preparing: false });
    expect(data.library[0].skips).toBe(0);
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });
  it("再接続直後の一時停止通知でも、開始要求を維持する", async () => {
    const controller = setup();
    await controller.play("library");
    controller.connectYoutube({ sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port);
    await controller.handleYoutube(7, { ...state(), paused: true });
    expect(postMessage).toHaveBeenLastCalledWith({ type: "yt-cmd", cmd: "play", value: undefined });
    expect(session.playerWantsPlay).toBe(true);
  });
});
