import { attachPanel } from "./player-panel-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEntry, Recommendation, Track } from "../src/core/types";
import { createPlayerController, type PlayerData } from "../src/background/player";
import { defaultShared, isReceivedTrack } from "../src/background/library-sharing";
import { emptyFriendState } from "../src/shared/friends";
import { defaultSettings } from "../src/shared/storage";

let panel: Awaited<ReturnType<typeof attachPanel>>;
const track = (index: number): Track => {
  const id = `dummyShr${String(index).padStart(3, "0")}`;
  return { id: `yt:${id}`, youtubeId: id, title: `track-${index}`, artist: `artist-${index}`, tags: ["rock"] };
};
const entry = (index: number, shared = false): LibraryEntry => ({ track: track(index), liked: true, disliked: false, shared, plays: 0, skips: 0, addedAt: 0 });
const recommendation = (index: number): Recommendation => ({ track: track(index), score: 1, likedBy: 1, reasons: [] });
const FRIEND = "did:key:dummy-friend";

describe("再生といいねで加わる曲の共有の既定値", () => {
  let data: PlayerData;
  let player: ReturnType<typeof createPlayerController>;
  const finish = () => panel.end(data.player.queue[data.player.queueIndex].youtubeId!);
  const added = (index: number) => data.library.find(item => item.track.id === track(index).id);
  beforeEach(async () => {
    const friendState = emptyFriendState();
    friendState.friends.push({ did: FRIEND, name: "dummy", addedAt: 1, online: false });
    friendState.libraries[FRIEND] = { rev: 1, receivedAt: 1,
      tracks: [10, 11, 12, 13, 14, 15].map(index => ({ track: track(index), liked: true, plays: 1 })) };
    data = { library: [], recommendations: [20, 21].map(recommendation), friendState,
      consent: { version: 1, decidedAt: 1, global: "share", autoImport: false, allSites: false },
      settings: { ...defaultSettings, shareByDefault: true }, player: { queue: [], queueIndex: -1, source: "mix" } };
    const session: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: { session: { get: async () => session, set: async (patch: Record<string, unknown>) => Object.assign(session, patch) } },
      runtime: { sendMessage: vi.fn(async () => ({ ok: true })) },
      tabs: { create: vi.fn(async () => ({ id: 7 })), get: vi.fn(async () => ({ id: 7 })),
        update: vi.fn(async () => ({ id: 7 })), remove: vi.fn(async () => {}) },
    });
    player = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); }, changed: vi.fn() });
    panel = await attachPanel(player);
  });

  it("フレンドの曲の個別再生で完走した曲を共有しない", async () => {
    await player.playFriendTrack(track(10));
    await finish();
    expect(added(10)).toMatchObject({ plays: 1, shared: false });
  });
  it("おすすめの再生で完走した曲を共有しない", async () => {
    await player.play("recommendations");
    await finish();
    expect(added(20)).toMatchObject({ plays: 1, shared: false });
  });
  it("ミックスで完走したフレンドの曲を共有しない", async () => {
    data.mixes = [{ id: "dummy-mix", name: "mix", trackKeys: ["a", "b"] }];
    data.mixTracks = { "dummy-mix": { tracks: { a: track(11), b: track(30) } } };
    await player.play("mix:dummy-mix");
    await finish();
    expect(added(11)).toMatchObject({ shared: false });
    // A mix also holds tracks that are neither a friend's nor recommended.
    await finish();
    expect(added(30)).toMatchObject({ shared: true });
  });
  it("ラジオで完走した曲を共有しない", async () => {
    await player.startRadio({ kind: "taste" });
    const first = data.player.queue[0];
    await finish();
    expect(data.library.find(item => item.track.id === first.id)).toMatchObject({ plays: 1, shared: false });
  });
  it("いいねした受信済みの曲を共有しない", async () => {
    await player.playFriendTrack(track(12));
    await player.command("like");
    expect(added(12)).toMatchObject({ liked: true, shared: false });
    await player.play("recommendations", 1);
    await player.command("like");
    expect(added(21)).toMatchObject({ liked: true, shared: false });
  });
  it("自分で追加した曲は従来どおり既定値に従う", async () => {
    await player.queue({ type: "queue-add", tracks: [track(40), track(41)] });
    await player.command("toggle");
    await player.command("like");
    expect(added(40)).toMatchObject({ liked: true, shared: true });
    await player.command("next");
    await finish();
    expect(added(41)).toMatchObject({ plays: 1, shared: true });
    data.settings.shareByDefault = false;
    await player.queue({ type: "queue-add", tracks: [track(42)] });
    await player.command("select", data.player.queue.length - 1);
    await finish();
    expect(added(42)).toMatchObject({ shared: false });
  });
  it("既存の項目の shared を再生でもいいねでも書き換えない", async () => {
    data.library = [entry(10, true), entry(13, false), entry(50, false)];
    await player.playFriendTrack(track(10));
    await finish();
    expect(added(10)).toMatchObject({ plays: 1, shared: true });
    await player.playFriendTrack(track(13));
    await player.command("like");
    await player.command("like");
    expect(added(13)).toMatchObject({ shared: false });
    await player.queue({ type: "queue-add", tracks: [track(50)] });
    await player.command("select", data.player.queue.length - 1);
    await finish();
    expect(added(50)).toMatchObject({ plays: 1, shared: false });
  });
});

describe("一緒に聴くで受け取った曲の共有の既定値", () => {
  let data: PlayerData;
  let following: { playing: boolean } | undefined;
  let player: ReturnType<typeof createPlayerController>;
  const finish = () => panel.end(data.player.queue[data.player.queueIndex].youtubeId!);
  const added = (index: number) => data.library.find(item => item.track.id === track(index).id);
  beforeEach(async () => {
    following = undefined;
    data = { library: [entry(1, true)], recommendations: [], friendState: emptyFriendState(),
      settings: { ...defaultSettings, shareByDefault: true }, player: { queue: [], queueIndex: -1, source: "mix" } };
    const session: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: { session: { get: async () => session, set: async (patch: Record<string, unknown>) => Object.assign(session, patch) } },
      runtime: { sendMessage: vi.fn(async () => ({ ok: true })) },
      tabs: { create: vi.fn(async () => ({ id: 7 })), get: vi.fn(async () => ({ id: 7 })),
        update: vi.fn(async () => ({ id: 7 })), remove: vi.fn(async () => {}) },
    });
    player = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); },
      changed: vi.fn(), following: () => following });
    panel = await attachPanel(player);
  });

  it("追従中にホストの曲を完走しても、いいねしても共有しない", async () => {
    following = { playing: true };
    await player.followState(track(60), true, 0);
    expect(data.player.source).toBe("friend");
    await player.command("like");
    expect(added(60)).toMatchObject({ liked: true, shared: false });
    await player.followState(track(61), true, 0);
    await finish();
    expect(added(61)).toMatchObject({ plays: 1, shared: false });
  });
  it("追従を終えたあとも、このセッションで受け取った曲は共有しない", async () => {
    following = { playing: true };
    await player.followState(track(62), true, 0);
    following = undefined;
    await player.queue({ type: "queue-add", tracks: [track(62)] });
    await player.command("select", 1);
    await finish();
    expect(added(62)).toMatchObject({ shared: false });
  });
  it("ホストが受け入れたメンバーの提案曲を共有しない", async () => {
    await player.play("library");
    await player.applyProposal({ cmd: "track", track: track(63) });
    expect(data.player.queue[data.player.queueIndex]).toEqual(track(63));
    expect(data.player.source).toBe("mix");
    await player.command("like");
    expect(added(63)).toMatchObject({ liked: true, shared: false });
    await player.applyProposal({ cmd: "track", track: track(64) });
    await finish();
    expect(added(64)).toMatchObject({ plays: 1, shared: false });
  });
  it("一緒に聴いていない自分の曲は既定値に従う", async () => {
    await player.queue({ type: "queue-add", tracks: [track(65)] });
    await player.command("toggle");
    await finish();
    expect(added(65)).toMatchObject({ shared: true });
  });
});

describe("受信済みの曲の判定", () => {
  it("今のフレンドとおすすめだけを見て、別 ID でも同じ曲として扱う", () => {
    const state = emptyFriendState();
    state.libraries["did:key:dummy-removed"] = { rev: 1, receivedAt: 1, tracks: [{ track: track(1), liked: true, plays: 1 }] };
    const sources = { recommendations: [], friendState: state, settings: { shareByDefault: true } };
    expect(isReceivedTrack(track(1), sources)).toBe(false);
    expect(defaultShared(track(1), sources)).toBe(true);
    state.friends.push({ did: "did:key:dummy-removed", name: "dummy", addedAt: 1, online: false });
    expect(defaultShared(track(1), sources)).toBe(false);
    const copy = { ...track(1), id: "sp:dummy-other-id", youtubeId: undefined, spotifyId: "dummyspotifyid00000000" };
    expect(isReceivedTrack(copy, sources)).toBe(true);
    const ai = { id: `ai:${"c".repeat(64)}`, localAudioId: `ai:${"c".repeat(64)}`, title: "ai", artist: "", tags: [] };
    expect(defaultShared(ai, { ...sources, recommendations: [] })).toBe(false);
  });
});
