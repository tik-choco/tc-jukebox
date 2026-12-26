import type { EmbedEvent } from "../src/shared/yt-embed";
import { attachPanel } from "./player-panel-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEntry, PeerState, Track } from "../src/core/types";
import { buildMixQueue, buildQueue, createPlayerController, createPlayerView, isSkip } from "../src/background/player";
import { defaultSettings } from "../src/shared/storage";
import type { PlayerData } from "../src/background/player";

let panel: Awaited<ReturnType<typeof attachPanel>>;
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

describe("サイドパネルと再生履歴", () => {
  let data: PlayerData;
  let session: Record<string, unknown>;
  const postMessage = vi.fn();
  beforeEach(async () => {
    session = {};
    data = { library: [entry("a"), entry("b")], recommendations: [], settings: { ...defaultSettings }, player: { queue: [], queueIndex: -1, source: "mix" } };
    data.library[1].track.youtubeId = "lmnopqrstuv";
    postMessage.mockReset();
    vi.stubGlobal("chrome", {
      storage: { session: { get: vi.fn(async () => session), set: vi.fn(async (patch: Record<string, unknown>) => { Object.assign(session, patch); }) } },
      tabs: { remove: vi.fn(async () => undefined), create: vi.fn(async () => ({ id: 7 })), update: vi.fn(async () => ({ id: 7 })), get: vi.fn(async () => ({ id: 7 })) },
    });
  });
  async function setup() {
    const controller = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); }, changed: vi.fn() });
    panel = await attachPanel(controller, postMessage);
    return controller;
  }
  it("prompts for a link for a song in a saved mix", async () => {
    const pending: Track = { id: "dummy-pending", title: "曲", artist: "歌手", tags: [] };
    data.mixes = [{ id: "dummy-mix", name: "テストミックス", trackKeys: ["pending", "next"] }];
    data.mixTracks = { "dummy-mix": { tracks: { pending, next: data.library[1].track } } };
    data.library = [];
    const controller = await setup();
    await controller.play("mix:dummy-mix");
    expect(data.player).toMatchObject({ source: "mix:dummy-mix", queueIndex: 0, queue: [pending, data.mixTracks["dummy-mix"].tracks.next] });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect((await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "online" })).sourceName).toBe("テストミックス");
    await expect(controller.retryWithYouTubeLink(pending.id, "https://youtu.be/dummyvideo1")).resolves.toEqual({ ok: true });
    expect(data.player.queue[0].youtubeId).toBe("dummyvideo1");
    await panel.end("dummyvideo1");
    expect(data.player.queueIndex).toBe(1);
    expect(data.player.source).toBe("mix:dummy-mix");
  });
  const state = (videoId = "abcdefghijk", currentTime = 10): EmbedEvent => ({ type: "state", videoId, currentTime, duration: 100, paused: false, ended: false });
  it("異なる動画IDの重複を統合し、再生中のキュー位置と動画を維持する", async () => {
    const controller = await setup();
    await controller.play("library", 1);
    await panel.event(state("lmnopqrstuv", 40));
    const originals = data.library.map(item => item.track);
    const canonical = { ...originals[0], title: "正式な曲名" };
    const library = [{ ...data.library[0], track: canonical }];
    await controller.updateLibraryTrack(library, originals[0], canonical, [originals[1]]);
    expect(data.player.queue).toEqual([canonical, canonical]);
    expect(data.player.queueIndex).toBe(1);
    expect(chrome.tabs.update).not.toHaveBeenCalled();
    expect(session.playbackVideoId).toBe("lmnopqrstuv");
    expect((await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "online" })).current?.track).toEqual(canonical);
    await panel.event(state("lmnopqrstuv", 90));
    expect((await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "online" })).position).toBe(90);
    await panel.end("abcdefghijk");
    expect(data.library[0].plays).toBe(0);

    await panel.end("lmnopqrstuv");
    await panel.end("lmnopqrstuv");
    expect(data.library).toHaveLength(1);
    expect(data.library[0].plays).toBe(1);
  });
  it("plays an existing video when the selected song is merged into a matching library entry", async () => {
    data.library[1].track = { id: "sp:pending", title: "仮の曲名", artist: "歌手", tags: [] };
    const controller = await setup();
    await controller.play("library", 1);
    const pending = data.library[1].track;
    const canonical = data.library[0].track;
    await controller.updateLibraryTrack([data.library[0]], pending, canonical);
    expect(data.player.queue).toEqual([canonical, canonical]);
    expect(data.player.queueIndex).toBe(1);
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ videoId: "abcdefghijk" }));
    expect(session.playbackVideoId).toBe("abcdefghijk");
    await panel.end("abcdefghijk");
    expect(data.library[0].plays).toBe(1);
  });
  it("keeps the paste-link prompt when a song without a video ID is merged", async () => {
    const pending = { id: "ext:pending", title: "仮の曲名", artist: "歌手", tags: [] };
    const canonical = { ...pending, id: "ext:canonical", title: "正式な曲名" };
    data.library[0].track = canonical;
    data.library[1].track = pending;
    const controller = await setup();
    await controller.play("library", 1);
    await controller.updateLibraryTrack([data.library[0]], pending, canonical, [canonical]);
    expect(chrome.tabs.update).not.toHaveBeenCalled();
    expect(session.playback).toMatchObject({ unresolvedTrackId: canonical.id });
    await expect(controller.retryWithYouTubeLink(canonical.id, "https://youtu.be/abcdefghijk")).resolves.toEqual({ ok: true });
    expect(data.player.queue[data.player.queueIndex].youtubeId).toBe("abcdefghijk");
    expect(data.library[0].userYouTubeId).toBe("abcdefghijk");
  });
  it("手動で次へ進むと80%未満の曲にスキップを記録する", async () => {
    const controller = await setup();
    await controller.play("library");
    await panel.event(state());
    await controller.command("next");
    expect(data.library[0].skips).toBe(1);
    expect(data.player.queueIndex).toBe(1);
  });
  it("終了時に再生回数を一度記録して次のURLへ遷移する", async () => {
    const controller = await setup();
    await controller.play("library");
    await panel.end("abcdefghijk");
    await panel.end("abcdefghijk");
    expect(data.library[0].plays).toBe(1);
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ videoId: "lmnopqrstuv" }));
  });
  it("最後の曲の終了が重複しても再生回数を増やさない", async () => {
    const controller = await setup();
    await controller.play("library", 1);
    await panel.end("lmnopqrstuv");
    await panel.end("lmnopqrstuv");
    expect(data.library[1].plays).toBe(1);
  });
  it("counts the listening log exactly where the play count increases, never for a skip", async () => {
    const playCounted = vi.fn();
    const controller = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); }, changed: vi.fn(), playCounted });
    panel = await attachPanel(controller, postMessage);
    await controller.play("library");
    await panel.event(state());
    await controller.command("next");
    expect(data.library[0]).toMatchObject({ plays: 0, skips: 1 });
    expect(playCounted).not.toHaveBeenCalled();
    await panel.end("lmnopqrstuv");
    await panel.end("lmnopqrstuv");
    expect(data.library[1].plays).toBe(1);
    expect(playCounted).toHaveBeenCalledExactlyOnceWith(data.library[1].track);
  });
  it("keeps playing and counting plays when the listening log throws", async () => {
    const controller = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); }, changed: vi.fn(),
      playCounted: () => { throw new Error("log failed"); } });
    panel = await attachPanel(controller, postMessage);
    await controller.play("library", 1);
    await panel.end("lmnopqrstuv");
    expect(data.library[1].plays).toBe(1);
  });
  it("完走後に YouTube 側で同じ曲を頭から再生し直しても次の完走を記録する", async () => {
    const controller = await setup();
    await controller.play("library", 1);
    await panel.end("lmnopqrstuv");
    await panel.event({ type: "state", videoId: "lmnopqrstuv", currentTime: 1, duration: 200, paused: false, ended: false });
    await panel.end("lmnopqrstuv");
    await panel.end("lmnopqrstuv");
    expect(data.library[1].plays).toBe(2);
  });
  it("最後の曲を再度開始すると次の完走も記録する", async () => {
    const controller = await setup();
    await controller.play("library", 1);
    await panel.end("lmnopqrstuv");
    await controller.command("toggle");
    await panel.end("lmnopqrstuv");
    await panel.end("lmnopqrstuv");
    expect(data.library[1].plays).toBe(2);
    expect(data.player.queueIndex).toBe(1);
    expect(postMessage.mock.calls.filter(([message]) => message.type === "embed-load")).toHaveLength(2);
  });
  it("おすすめ完走をライブラリへ追加する", async () => {
    data.library = [];
    data.recommendations = [recommended("r")];
    const controller = await setup();
    await controller.play("recommendations");
    await panel.end("abcdefghijk");
    expect(data.library[0]).toMatchObject({ plays: 1, liked: false, shared: false });
  });
  it("5秒以上の前へ操作は頭出しし、自動再生拒否はジェスチャーの案内へ反映する", async () => {
    const controller = await setup();
    await controller.play("library");
    await panel.event(state());
    await controller.command("prev");
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "embed-command", cmd: "seek", value: 0 }));
    await panel.event({ type: "blocked" });
    expect(chrome.tabs.update).not.toHaveBeenCalledWith(7, { active: true });
    expect((await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "online" })).needsGesture).toBe(true);
    await controller.reset();
    expect(session.playerTabId).toBeUndefined();
  });
  it("restores a pending search as a paste-link prompt without changing the selected song", async () => {
    data.library[0].track = { id: "sp:pending", title: "曲", artist: "歌手", tags: [] };
    data.player = { queue: data.library.map(item => item.track), queueIndex: 0, source: "library" };
    session = { playerTabId: 7, resolvingTrackId: "sp:pending", playerWantsPlay: true };
    const controller = await setup();
    await controller.initialize();
    expect(await controller.view({ peers: {}, onlinePeerIds: new Set(), network: "offline" }))
      .toMatchObject({ queueIndex: 0, videoLookupFailed: true, preparing: false });
    expect(data.library[0].skips).toBe(0);
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });
});
