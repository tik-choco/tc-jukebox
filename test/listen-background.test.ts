import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createListenController, LISTEN_SEEK_COOLDOWN_MS, type ListenPlayer } from "../src/background/listen";
import { createPlayerController, type PlayerData } from "../src/background/player";
import { createListenRoom, reduceListenRoom } from "../src/core/listen-together";
import { localizedMessage as t } from "../src/shared/localized-message";
import type { ListenPlaybackReport, ListenSync, ListenView } from "../src/shared/listen";
import { defaultSettings } from "../src/shared/storage";
import type { Track } from "../src/core/types";

const track: Track = { id: "yt:abcdefghijk", youtubeId: "abcdefghijk", title: "曲", artist: "歌手", tags: [] };
let session: Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers();
  session = {};
  vi.stubGlobal("chrome", {
    storage: { session: { get: vi.fn(async () => session), set: vi.fn(async (patch: Record<string, unknown>) => { Object.assign(session, patch); }) } },
    tabs: { remove: vi.fn(async () => undefined), create: vi.fn(async () => ({ id: 7 })), update: vi.fn(async () => ({ id: 7 })), get: vi.fn(async () => ({ id: 7 })) },
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const view = (role: ListenView["role"], status: ListenView["status"] = "synced"): ListenView =>
  ({ role, status, selfDid: "did:key:self", hostDid: "did:key:host", members: [] });
const playing = (): ListenSync => ({ offsetMs: 500, state: reduceListenRoom(
  createListenRoom({ did: "did:key:host", peerId: "host" }), { type: "track", at: Date.now() - 20_000, track, playing: true }) });

function controller() {
  const player = {
    listenPlayback: vi.fn<ListenPlayer["listenPlayback"]>(async () => ({ track, playing: true, positionMs: 1_000, at: Date.now() })),
    followState: vi.fn<ListenPlayer["followState"]>(async () => {}),
    followDrift: vi.fn<ListenPlayer["followDrift"]>(async () => true),
    applyProposal: vi.fn<ListenPlayer["applyProposal"]>(async () => {}),
  };
  const report = vi.fn<(playback: ListenPlaybackReport) => Promise<void>>(async () => {});
  // Like the background queue, run tasks later so that bursts can be coalesced.
  const tasks: (() => Promise<unknown>)[] = [];
  const listen = createListenController({ player, report, enqueue: task => { tasks.push(task); } });
  return { player, report, tasks, listen };
}

it("applies a host change once, then only corrects drift after the cooldown", async () => {
  const { player, listen } = controller();
  const sync = playing();
  await listen.receive(view("member"), sync);
  expect(player.followState).toHaveBeenCalledExactlyOnceWith(sync.state.track, true, 20_500);
  expect(listen.following).toEqual({ playing: true });
  await listen.receive(view("member"), sync);
  expect(player.followDrift).not.toHaveBeenCalled();
  vi.advanceTimersByTime(LISTEN_SEEK_COOLDOWN_MS);
  await listen.receive(view("member"), sync);
  expect(player.followDrift).toHaveBeenCalledExactlyOnceWith(sync.state.track, 20_500 + LISTEN_SEEK_COOLDOWN_MS);
  expect(player.followState).toHaveBeenCalledOnce();
});

it("stops following when the room is left or the host goes away", async () => {
  const { player, listen, report } = controller();
  await listen.receive(view("member"), playing());
  await listen.receive(view("member", "waiting"));
  expect(listen.following).toBeUndefined();
  expect(listen.member).toBe(true);
  await listen.receive(null);
  expect(listen.following).toBeUndefined();
  expect(listen.member).toBe(false);
  listen.changed();
  expect(player.followState).toHaveBeenCalledOnce();
  expect(report).not.toHaveBeenCalled();
});

it("reports the host's playback on room ticks and player changes until the room is reset", async () => {
  const { player, listen, report, tasks } = controller();
  await listen.receive(view("host"));
  expect(report).toHaveBeenCalledWith({ track, playing: true, positionMs: 1_000, at: Date.now() });
  expect(listen.following).toBeUndefined();
  listen.changed();
  listen.changed();
  expect(tasks).toHaveLength(1);
  await tasks[0]();
  expect(report).toHaveBeenCalledTimes(2);
  await listen.reset();
  listen.changed();
  expect(report).toHaveBeenCalledTimes(2);
  expect(player.followState).not.toHaveBeenCalled();
});

it("applies proposals only as a host that allows them", async () => {
  const { player, listen } = controller();
  for (const next of [view("host"), { ...view("member"), guestControl: true }]) {
    await listen.receive(next);
    await listen.proposed({ cmd: "pause" });
  }
  expect(player.applyProposal).not.toHaveBeenCalled();
  await listen.receive({ ...view("host"), guestControl: true });
  await listen.proposed({ cmd: "pause" });
  expect(player.applyProposal).toHaveBeenCalledExactlyOnceWith({ cmd: "pause" });
});

it("knows where the host is now", async () => {
  const { listen } = controller();
  const sync = playing();
  await listen.receive(view("member"), sync);
  vi.advanceTimersByTime(3_000);
  expect(listen.target).toEqual({ track: sync.state.track, positionMs: 23_500 });
  await listen.receive(view("member", "waiting"));
  expect(listen.target).toBeUndefined();
});

it("turns a follower's controls into proposals when the host allows them", async () => {
  const entry = { track, liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 1 };
  const data: PlayerData = { library: [entry], recommendations: [], settings: { ...defaultSettings }, player: { queue: [], queueIndex: -1, source: "mix" } };
  const propose = vi.fn(async () => {});
  const player = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); },
    changed: vi.fn(), following: () => ({ playing: false }), propose: () => propose });
  await player.command("toggle");
  await player.start();
  await player.command("next");
  await player.command("seek", 12.5);
  await player.play("library");
  expect(propose.mock.calls).toEqual([[{ cmd: "play" }], [{ cmd: "play" }], [{ cmd: "next" }],
    [{ cmd: "seek", positionMs: 12_500 }], [{ cmd: "track", track }]]);
  await expect(player.command("prev")).rejects.toThrow(t("listenHostOnly"));
  await expect(player.queue({ type: "queue-clear" })).rejects.toThrow(t("listenHostOnly"));
  expect(data.player.queue).toEqual([]);
  expect(chrome.tabs.create).not.toHaveBeenCalled();
});

it("applies a proposed track and next on the host without counting a skip", async () => {
  const other: Track = { ...track, id: "yt:bbbbbbbbbbb", youtubeId: "bbbbbbbbbbb", title: "Other" };
  const proposed: Track = { ...track, id: "yt:ccccccccccc", youtubeId: "ccccccccccc", title: "Proposed" };
  const library = [track, proposed].map(item => ({ track: item, liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 1 }));
  const data: PlayerData = { library, recommendations: [], settings: { ...defaultSettings }, player: { queue: [track, other], queueIndex: 0, source: "mix" } };
  session = { playerTabId: 7, playback: { playing: true, position: 10, duration: 100, needsGesture: false } };
  const player = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); }, changed: vi.fn() });
  await player.initialize();
  await player.applyProposal({ cmd: "track", track: proposed });
  expect(data.player.queue.map(item => item.id)).toEqual([track.id, proposed.id, other.id]);
  expect(data.player.queueIndex).toBe(1);
  await player.handleYoutube(7, { type: "yt-state", videoId: "ccccccccccc", currentTime: 10, duration: 100, paused: false, ended: false });
  await player.applyProposal({ cmd: "next" });
  expect(data.player.queueIndex).toBe(2);
  expect(data.library.map(entry => entry.skips)).toEqual([0, 0]);
});

it.each(["tab", "embed"] as const)("resumes a blocked follower at the host's current position in the %s", async output => {
  const data: PlayerData = { library: [], recommendations: [], settings: { ...defaultSettings }, player: { queue: [], queueIndex: -1, source: "mix" } };
  let positionMs = 30_000;
  const player = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); },
    changed: vi.fn(), following: () => ({ playing: true }), followTarget: () => ({ track, positionMs }) });
  const postMessage = vi.fn();
  const port = { sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port;
  if (output === "embed") await player.panelReady(port);
  await player.followState(track, true, positionMs);
  if (output === "tab") {
    await player.connectYoutube(port);
    await player.handleYoutube(7, { type: "yt-state", videoId: "abcdefghijk", currentTime: 30, duration: 100, paused: true, ended: false });
    // Playback is not confirmed, so the start attempt expires.
    await vi.advanceTimersByTimeAsync(10_000);
  } else {
    const { generation } = postMessage.mock.calls.map(([message]) => message).find(message => message.type === "embed-load");
    await player.handleEmbed(port, generation, { type: "blocked" });
  }
  const options = { peers: {}, onlinePeerIds: new Set<string>(), network: "offline" as const };
  expect(await player.view(options)).toMatchObject({ needsGesture: true, listenBlocked: true });

  postMessage.mockClear();
  positionMs = 45_000;
  await player.start({ id: 3, windowId: 1 });
  const type = output === "tab" ? "yt-cmd" : "embed-command";
  expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type, cmd: "play" }));
  expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type, cmd: "seek", value: 45 }));
});

it("loads, seeks and pauses the follower's player and leaves control to the host", async () => {
  let following: { playing: boolean } | undefined = { playing: true };
  const data: PlayerData = { library: [], recommendations: [], settings: { ...defaultSettings }, player: { queue: [], queueIndex: -1, source: "mix" } };
  const player = createPlayerController({ getData: async () => structuredClone(data), save: async patch => { Object.assign(data, patch); },
    changed: vi.fn(), following: () => following });
  const postMessage = vi.fn();
  const port = { sender: { tab: { id: 7 } }, postMessage, onDisconnect: { addListener: vi.fn() } } as unknown as chrome.runtime.Port;
  const state = (currentTime: number) => player.handleYoutube(7,
    { type: "yt-state", videoId: "abcdefghijk", currentTime, duration: 100, paused: false, ended: false });
  const seek = (value: number) => ({ type: "yt-cmd", cmd: "seek", value });

  await player.followState(track, true, 30_000);
  expect(data.player).toMatchObject({ queue: [track], queueIndex: 0 });
  expect(chrome.tabs.create).toHaveBeenCalledOnce();
  await player.connectYoutube(port);
  await state(10);
  expect(postMessage).toHaveBeenCalledWith(seek(30));

  postMessage.mockClear();
  expect(await player.followDrift(track, 10_100)).toBe(false);
  expect(await player.followDrift(track, 45_000)).toBe(true);
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(seek(45));
  expect(await player.listenPlayback()).toEqual({ track, playing: true, positionMs: 10_000, at: Date.now() });

  postMessage.mockClear();
  const denied = t("listenHostOnly");
  await expect(player.command("toggle")).rejects.toThrow(denied);
  await expect(player.command("seek", 5)).rejects.toThrow(denied);
  await expect(player.command("next")).rejects.toThrow(denied);
  await expect(player.play("library")).rejects.toThrow(denied);
  await expect(player.queue({ type: "queue-clear" })).rejects.toThrow(denied);
  expect(postMessage).not.toHaveBeenCalled();

  await player.followState(track, false, 60_000);
  expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "yt-cmd", cmd: "pause" }));
  expect(postMessage).toHaveBeenCalledWith(seek(60));

  following = undefined;
  postMessage.mockClear();
  await player.command("seek", 5);
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(seek(5));
});
