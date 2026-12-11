import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_STORED_PEERS, PEER_TTL_MS, PROTOCOL_VERSION } from "../src/core/constants";
import { createDidIdentity } from "@tik-choco/mistseed/identity";
import { MESSAGES_JA } from "@tik-choco/mistai";
import { createProvider, patchProvider, setDefaultModel } from "@tik-choco/mistai/llm-config";
import { cosine, distance3, tasteProfile } from "../src/core/features";
import { toWireTrack } from "../src/core/protocol";
import type { LibraryEntry, Track } from "../src/core/types";
import { defaultAiSettings, migrateAiSettings, resolveAiTarget } from "../src/shared/ai-config";
import { aiTarget } from "../src/shared/ai-consent";
import { aiSongTrack } from "../src/shared/ai-songs";
import type { AiSong } from "../src/shared/ai-songs";
import type { AiSongContextReply, AiSongContextRequest, AiSongDashboardRequest, AiSongReply } from "../src/shared/ai-song-messages";
import { MAX_GLOBAL_AI_SONG_BYTES, type GlobalAiDashboardRequest, type GlobalAiOffer, type GlobalAiPreviewEvent } from "../src/shared/global-ai";
import type { VaultDataRequest, VaultDataResult } from "../src/background/vault";
import { emptyFriendState } from "../src/shared/friends";
import { LIBRARY_TOMBSTONE_TTL } from "../src/shared/library-tombstones";
import type { DashboardRequest, DashboardResult, TrackCreditsResult, NowPlayingListened, NowPlayingResult, NowPlayingState, OffscreenEvent, OverlayInbound, OverlayOutbound, OverlayVisibilityRequest, PanelInbound, PanelOutbound, PopupRequest, PopupStateResult, YoutubeInbound } from "../src/shared/messages";
import type { PlaylistListResult, PlaylistMutationResult, PlaylistPickerRequest } from "../src/shared/messages";
import { enrichKeyless, fetchTrackCredits, MetadataError } from "../src/shared/metadata";
import type { TrackCredits } from "../src/shared/metadata";
import { connectSpotify, importTopTracks, refreshSpotify, SPOTIFY_TRIAL_ERROR } from "../src/shared/spotify";
import { defaultSettings, readLocal } from "../src/shared/storage";
import type { LocalData, LocalLibraryEntry, SpotifyAuth } from "../src/shared/storage";
import { PLAYLIST_TOMBSTONE_TTL } from "../src/shared/playlists";
import { externalTrackId } from "../src/shared/playlist-track";
import { portableTrack } from "../src/shared/vault-library";
import { createVaultSnapshot } from "../src/shared/vault-data";
import { listeningLogMonthKey, localDateKey, localMonthKey } from "../src/core/listening-log";
import { sharedLibraryFixture } from "./fixtures/shared-library";
import { ProtocolHost } from "../src/offscreen/protocol";
import { fetchYouTubeTrack, youtubeThumbnail } from "../src/shared/youtube";
import type { NetworkDiagnosticsRequest, NetworkDiagnosticsResult } from "../src/shared/network-diagnostics";
import type { RadioStationResult } from "../src/shared/radio-station-messages";
import type { RadioStationStore } from "../src/shared/radio-stations";

vi.mock("../src/shared/spotify", async (load) => ({
  ...await load<typeof import("../src/shared/spotify")>(),
  connectSpotify: vi.fn(), importTopTracks: vi.fn(), refreshSpotify: vi.fn(),
}));
vi.mock("../src/shared/metadata", async (load) => ({
  ...await load<typeof import("../src/shared/metadata")>(),
  enrichKeyless: vi.fn(), fetchTrackCredits: vi.fn(),
}));
vi.mock("../src/shared/youtube", async (load) => ({
  ...await load<typeof import("../src/shared/youtube")>(),
  fetchYouTubeTrack: vi.fn(),
}));

function event<T extends unknown[]>() {
  const listeners: ((...args: T) => unknown)[] = [];
  return {
    addListener: (listener: (...args: T) => unknown) => { listeners.push(listener); },
    emit: (...args: T) => { for (const listener of listeners) listener(...args); },
  };
}

const youtubeTrack: Track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "Track", artist: "Artist", tags: ["rock"] };
const libraryEntry: LibraryEntry = {
  track: youtubeTrack, liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 1, metaCheckedAt: 2,
};
const eligibleEntry: LocalLibraryEntry = { ...libraryEntry, metadataPermission: "manual" };
const auth: SpotifyAuth = { accessToken: "access", refreshToken: "refresh", expiresAt: 0 };
type WithoutTarget<T> = T extends unknown ? Omit<T, "target"> : never;
type DashboardInput = WithoutTarget<DashboardRequest>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function startBackground(
  initial: Partial<LocalData> = {}, alarms: Record<string, number> = {}, session: Record<string, unknown> = {},
  replacementAtStartup?: { addedId: number; removedId: number },
) {
  const data = structuredClone({
    migrations: { anonShareV1: true, anonShareV2: true },
    consent: { version: 1, decidedAt: 1, global: "share" as const, autoImport: true, allSites: false },
    settings: { ...defaultSettings, autoImport: true, shareByDefault: true },
    ...(initial.settings?.ai && { aiConsent: { at: 1, target: aiTarget(initial.settings.ai) } }),
    ...initial,
  });
  const startup = deferred<void>();
  session.nodeId ??= "self";
  const chrome = {
    alarms: {
      get: vi.fn(async (name: string) => alarms[name] ? { periodInMinutes: alarms[name] } : undefined),
      create: vi.fn(), clear: vi.fn(async () => true), onAlarm: event<[{ name: string }]>(),
    },
    commands: { onCommand: event<[string, chrome.tabs.Tab?]>() },
    offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined), createDocument: vi.fn().mockResolvedValue(undefined), Reason: { WEB_RTC: "WEB_RTC" } },
    permissions: { contains: vi.fn().mockResolvedValue(true), remove: vi.fn().mockResolvedValue(true), onRemoved: event<[chrome.permissions.Permissions]>() },
    scripting: {
      getRegisteredContentScripts: vi.fn().mockResolvedValue([]),
      registerContentScripts: vi.fn().mockResolvedValue(undefined),
      unregisterContentScripts: vi.fn().mockResolvedValue(undefined),
    },
    runtime: {
      id: "test",
      getURL: (path: string) => `chrome-extension://test/${path}`,
      getManifest: () => ({ content_scripts: [{ js: ["overlay.js"], matches: ["https://www.youtube.com/*"] }] }),
      getContexts: vi.fn().mockResolvedValue([{ contextId: "offscreen" }]),
      sendMessage: vi.fn().mockResolvedValue({ ok: true }),
      onMessage: event<[DashboardRequest | PopupRequest | NowPlayingListened | NowPlayingState | OffscreenEvent | AiSongContextRequest | AiSongDashboardRequest | GlobalAiDashboardRequest | GlobalAiPreviewEvent | VaultDataRequest | ({ target: "background" } & PlaylistPickerRequest) | NetworkDiagnosticsRequest | { target: "background"; type: "peer-version-counts" }, chrome.runtime.MessageSender, (result: DashboardResult | PopupStateResult | NowPlayingResult | PlaylistListResult | PlaylistMutationResult | AiSongContextReply | AiSongReply | VaultDataResult | NetworkDiagnosticsResult) => void]>(),
      onConnect: event<[unknown]>(), onStartup: event(), onInstalled: event<[chrome.runtime.InstalledDetails]>(),
    },
    storage: {
      onChanged: event<[Record<string, chrome.storage.StorageChange>, string]>(),
      local: {
        get: async () => structuredClone(data),
        clear: vi.fn(async () => { for (const key of Object.keys(data) as (keyof LocalData)[]) delete data[key]; }),
        set: vi.fn(async (patch: Partial<LocalData>) => { Object.assign(data, structuredClone(patch)); }),
        remove: async (keys: (keyof LocalData)[]) => { for (const key of keys) delete data[key]; },
      },
      session: {
        get: async () => {
          if (replacementAtStartup) await startup.promise;
          return structuredClone(session);
        },
        set: vi.fn(async (patch: Record<string, unknown>) => { Object.assign(session, structuredClone(patch)); }),
        clear: vi.fn(async () => { for (const key of Object.keys(session)) delete session[key]; }),
        remove: vi.fn(async (keys: string[]) => { for (const key of keys) delete session[key]; }),
      },
    },
    tabs: {
      get: vi.fn().mockResolvedValue({ url: "https://www.youtube.com/watch?v=dummyVid001" }),
      sendMessage: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 101 }),
      update: vi.fn().mockResolvedValue({ id: 101 }), remove: vi.fn().mockResolvedValue(undefined),
      onRemoved: event<[number]>(), onUpdated: event<[number, { url?: string; status?: string }, { url?: string }?]>(),
      onReplaced: event<[number, number]>(), onActivated: event<[{ tabId: number; windowId: number }]>(),
    },
    windows: { update: vi.fn().mockResolvedValue(undefined) },
    sidePanel: { open: vi.fn().mockResolvedValue(undefined) },
  };
  vi.stubGlobal("chrome", chrome);
  if (replacementAtStartup) chrome.tabs.get.mockImplementation(async (id?: number) => {
    if (id === replacementAtStartup.removedId) throw new Error("replaced tab");
    return { url: "https://www.youtube.com/watch?v=dummyVid001" };
  });
  await import("../src/background/index");
  if (replacementAtStartup) {
    chrome.tabs.onReplaced.emit(replacementAtStartup.addedId, replacementAtStartup.removedId);
    startup.resolve();
  }
  function dashboard(request: DashboardInput): Promise<DashboardResult> {
    return new Promise((resolve) => chrome.runtime.onMessage.emit(
      { ...request, target: "background" } as DashboardRequest,
      { id: "test", url: chrome.runtime.getURL("dashboard.html") },
      (result) => resolve(result as DashboardResult),
    ));
  }
  function popup(request: WithoutTarget<PopupRequest>): Promise<DashboardResult | PopupStateResult> {
    return new Promise(resolve => chrome.runtime.onMessage.emit(
      { ...request, target: "background" } as PopupRequest,
      { id: "test", url: chrome.runtime.getURL("popup.html") },
      (result) => resolve(result as DashboardResult | PopupStateResult),
    ));
  }
  function playlistPicker(request: PlaylistPickerRequest, sender: chrome.runtime.MessageSender) {
    return new Promise(resolve => chrome.runtime.onMessage.emit({ ...request, target: "background" }, sender, resolve));
  }
  function listen(message: Partial<NowPlayingListened> = {}, url = "https://open.spotify.com/", id = "test"): Promise<NowPlayingResult> {
    return new Promise((resolve) => chrome.runtime.onMessage.emit(
      { type: "np-listened", eventId: crypto.randomUUID(), title: "Track", artist: "Artist", ...message },
      { id, frameId: 0, tab: { id: 95, url } as chrome.tabs.Tab },
      (result) => resolve(result as NowPlayingResult),
    ));
  }
  function pageState(message: Omit<Extract<NowPlayingState, { playing: boolean }>, "type"> | { cleared: true },
    tabId = 95, url = "https://open.spotify.com/", sender: Partial<chrome.runtime.MessageSender> = {},
  ): Promise<NowPlayingResult> {
    return new Promise((resolve) => chrome.runtime.onMessage.emit(
      { type: "np-state", ...message }, { id: "test", frameId: 0, tab: { id: tabId, url } as chrome.tabs.Tab, ...sender },
      (result) => resolve(result as NowPlayingResult),
    ));
  }
  function overlayTab(id = 95, url = "https://open.spotify.com/", documentId?: string, senderUrl?: string, frameId = 0) {
    const port = {
      name: "overlay", sender: { id: "test", frameId, tab: { id, url: url || undefined }, documentId, url: senderUrl },
      onMessage: event<[OverlayInbound]>(), onDisconnect: event(), postMessage: vi.fn<(message: OverlayOutbound) => void>(),
    };
    chrome.runtime.onConnect.emit(port);
    return {
      ...port,
      latestState: () => port.postMessage.mock.calls.map(([message]) => message).reverse().find((message) => message.type === "state"),
      add: async (message: OverlayInbound) => {
        port.postMessage.mockClear();
        port.onMessage.emit(message);
        return vi.waitFor(() => {
          const response = port.postMessage.mock.calls.map(([reply]) => reply).find((reply) => reply.type === "overlay-result");
          expect(response).toBeDefined();
          return response;
        });
      },
      visibility: async (message: OverlayVisibilityRequest) => {
        port.postMessage.mockClear();
        port.onMessage.emit(message);
        return vi.waitFor(() => {
          const response = port.postMessage.mock.calls.map(([reply]) => reply).find((reply) => reply.type === "overlay-visibility-result");
          expect(response).toBeDefined();
          return response;
        });
      },
    };
  }
  function youtubeTab(id: number) {
    const port = {
      name: "yt", sender: { id: "test", frameId: 0, url: "https://www.youtube.com/watch", tab: { id } },
      onMessage: event<[YoutubeInbound]>(), onDisconnect: event(), postMessage: vi.fn(),
    };
    chrome.runtime.onConnect.emit(port);
    return port.onMessage.emit;
  }
  await popup({ type: "popup-state" });
  return { chrome, data, dashboard, popup, playlistPicker, listen, pageState, overlayTab, youtubeTab };
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.mocked(enrichKeyless).mockImplementation(async (track) => track);
  vi.mocked(fetchTrackCredits).mockResolvedValue([]);
});

afterEach(async () => {
  await vi.advanceTimersByTimeAsync(0);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("forwards AI consent and settings changes to the offscreen document, which cannot observe storage", async () => {
  const { chrome } = await startBackground();
  chrome.runtime.sendMessage.mockClear();
  const forwarded = () => chrome.runtime.sendMessage.mock.calls.filter(([message]) => message?.type === "ai-approval-changed");
  chrome.storage.onChanged.emit({ library: { newValue: [] } }, "local");
  chrome.storage.onChanged.emit({ aiConsent: { newValue: undefined } }, "session");
  expect(forwarded()).toHaveLength(0);
  for (const key of ["aiConsent", "consent", "settings"]) chrome.storage.onChanged.emit({ [key]: { newValue: {} } }, "local");
  expect(forwarded()).toEqual(Array(3).fill([{ target: "offscreen", type: "ai-approval-changed" }]));
});

it("exposes transient incompatible peer counts only to developer dashboards without saving senders", async () => {
  const { chrome, dashboard } = await startBackground({ settings: { ...defaultSettings, showDeveloperInfo: true } });
  const sender = { id: "test", url: chrome.runtime.getURL("offscreen.html") };
  const request = { target: "background", type: "peer-version-counts" } as const;
  const counts = () => new Promise(resolve => chrome.runtime.onMessage.emit(request,
    { id: "test", url: chrome.runtime.getURL("dashboard.html") }, resolve));
  const untrusted = vi.fn();
  chrome.runtime.onMessage.emit(request, { id: "test", url: chrome.runtime.getURL("popup.html") }, untrusted);
  expect(untrusted).not.toHaveBeenCalled();
  chrome.storage.local.set.mockClear();
  for (const id of ["private-peer-one", "private-peer-two", "private-peer-one"]) {
    chrome.runtime.onMessage.emit({ target: "background", type: "peer-version", id, version: PROTOCOL_VERSION + 1 }, sender, () => {});
  }
  expect(await counts()).toEqual([{ version: PROTOCOL_VERSION + 1, count: 2 }]);
  expect(chrome.storage.local.set).not.toHaveBeenCalled();
  await dashboard({ type: "settings-update", settings: { showDeveloperInfo: false } });
  expect(await counts()).toEqual([]);
  await dashboard({ type: "settings-update", settings: { showDeveloperInfo: true } });
  expect(await counts()).toEqual([{ version: PROTOCOL_VERSION + 1, count: 2 }]);
  vi.setSystemTime(Date.now() + 600_000);
  expect(await counts()).toEqual([]);
});

it("combines background transitions with offscreen diagnostics and clears both from the dashboard", async () => {
  const { chrome } = await startBackground({ settings: { ...defaultSettings, showDeveloperInfo: true } });
  const send = (request: NetworkDiagnosticsRequest) => new Promise(resolve => chrome.runtime.onMessage.emit(request,
    { id: "test", url: chrome.runtime.getURL("dashboard.html#settings") }, resolve));
  const request = { target: "background", type: "network-diagnostics" } as const;
  const relay = { time: 0, source: "offscreen", kind: "p2p", level: "info", details: { event: "join-start", room: "GLOBAL" } };
  let offscreenEntries = [relay];
  chrome.runtime.sendMessage.mockImplementation(async (message: NetworkDiagnosticsRequest) => {
    if (message.type !== "network-diagnostics") return { ok: true };
    if (message.action === "clear") offscreenEntries = [];
    return { entries: offscreenEntries };
  });
  const untrustedReply = vi.fn();
  chrome.runtime.onMessage.emit({ ...request, action: "configure", enabled: true },
    { id: "test", url: chrome.runtime.getURL("popup.html") }, untrustedReply);
  expect(untrustedReply).not.toHaveBeenCalled();
  expect(await send({ ...request, action: "snapshot" })).toMatchObject({ enabled: false, entries: [] });
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith({ ...request, target: "offscreen", action: "snapshot" });

  await send({ ...request, action: "configure", enabled: true });
  chrome.runtime.onMessage.emit({ target: "background", type: "net-status", status: "connecting", reason: "global-joining" },
    { id: "test", url: chrome.runtime.getURL("offscreen.html") }, vi.fn());
  expect(await send({ ...request, action: "snapshot" })).toMatchObject({ enabled: true, network: "connecting", entries: [relay,
    { source: "background", details: { reason: "recording-enabled" } },
    { source: "background", details: { event: "transition", previousStatus: "offline", status: "connecting", reason: "global-joining" } },
  ] });
  expect(await send({ ...request, action: "clear" })).toMatchObject({ enabled: true, entries: [] });
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ ...request, target: "offscreen", action: "clear" });
  expect(await send({ ...request, action: "snapshot" })).toMatchObject({ enabled: true, entries: [] });
  expect(await send({ ...request, action: "configure", enabled: false })).toMatchObject({ enabled: false, entries: [] });
});

it.each([
  ["chrome-extension://test/dashboard.html#settings", true],
  ["chrome-extension://test/popup.html", true],
  ["chrome-extension://test/dashboard.html.extra", false],
  ["https://example.test/dashboard.html", false],
] as const)("restricts playback state watchers to trusted document URLs (%s)", async (url, accepted) => {
  const { chrome, dashboard } = await startBackground();
  const port = {
    name: "popup", sender: { id: "test", url },
    onMessage: { addListener: vi.fn() }, onDisconnect: { addListener: vi.fn() }, postMessage: vi.fn(),
  };
  chrome.runtime.onConnect.emit(port);
  expect(port.onMessage.addListener).toHaveBeenCalledTimes(accepted ? 1 : 0);
  await dashboard({ type: "settings-update", settings: { displayName: "テストの名前" } });
  if (accepted) await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith({ type: "popup-state-changed" }));
  else expect(port.postMessage).not.toHaveBeenCalled();
});

it("validates queue messages at the background boundary and returns the authoritative queue", async () => {
  const { chrome, dashboard, data } = await startBackground();
  const push = { target: "background", type: "queue-add", tracks: [youtubeTrack, youtubeTrack] } as const;
  for (const sender of [
    { id: "external", url: chrome.runtime.getURL("dashboard.html") },
    { id: "test", url: "https://example.test/dashboard.html" },
    { id: "test", url: chrome.runtime.getURL("popup.html") },
  ]) {
    const reply = vi.fn();
    chrome.runtime.onMessage.emit({ ...push, tracks: [...push.tracks] }, sender, reply);
    expect(reply).not.toHaveBeenCalled();
  }
  expect(await dashboard({ type: "queue-state" })).toMatchObject({ ok: true, queue: [] });
  expect(await dashboard({ type: "queue-add", tracks: [...push.tracks] })).toMatchObject({ ok: true, queue: [...push.tracks] });
  const panelReply = await new Promise(resolve => chrome.runtime.onMessage.emit(
    { target: "background", type: "queue-move", from: 0, to: 2 },
    { id: "test", url: chrome.runtime.getURL("player.html") }, resolve,
  ));
  expect(panelReply).toMatchObject({ ok: false });
  expect(await dashboard({ type: "queue-remove", index: 1.5 })).toMatchObject({ ok: false });
  expect(data.player?.queue).toEqual([...push.tracks]);
});

it("serializes edits from two screens and rejects the stale position before it removes a different track", async () => {
  const { dashboard, data } = await startBackground();
  const tracks = [1, 2, 3].map(index => ({ ...youtubeTrack, id: `yt:dummyVid00${index}`, youtubeId: `dummyVid00${index}`, title: `曲${index}` }));
  const added = await dashboard({ type: "queue-add", tracks }) as unknown as { revision: string };
  const [first, stale] = await Promise.all([
    dashboard({ type: "queue-remove", index: 0, revision: added.revision }),
    dashboard({ type: "queue-remove", index: 1, revision: added.revision }),
  ]);
  expect(first).toMatchObject({ ok: true });
  expect(stale).toMatchObject({ ok: false });
  expect(data.player?.queue).toEqual(tracks.slice(1));
});

it("serves the dashboard's player state and applies existing transport and volume commands", async () => {
  const second = { ...youtubeTrack, id: "yt:dummyVid002", youtubeId: "dummyVid002", title: "Second track" };
  const { chrome } = await startBackground({
    library: [libraryEntry, { ...libraryEntry, track: second }],
    player: { queue: [youtubeTrack, second], queueIndex: 0, source: "library" },
  });
  const send = (request: WithoutTarget<PopupRequest>): Promise<any> => new Promise(resolve => chrome.runtime.onMessage.emit(
    { target: "background", ...request }, { id: "test", url: `${chrome.runtime.getURL("dashboard.html")}#library` }, resolve,
  ));
  expect(await send({ type: "popup-state" })).toMatchObject({ ok: true, state: { current: { track: { id: youtubeTrack.id } } } });
  expect(await send({ type: "player-command", cmd: "volume", value: 45 })).toEqual({ ok: true });
  expect(await send({ type: "popup-state" })).toMatchObject({ ok: true, state: { volume: 45 } });
  expect(await send({ type: "player-command", cmd: "mute" })).toEqual({ ok: true });
  expect(await send({ type: "popup-state" })).toMatchObject({ ok: true, state: { muted: true } });
  expect(await send({ type: "player-command", cmd: "next" })).toEqual({ ok: true });
  expect(await send({ type: "popup-state" })).toMatchObject({ ok: true, state: { current: { track: { id: second.id } } } });
  expect(await send({ type: "player-command", cmd: "prev" })).toEqual({ ok: true });
  expect(await send({ type: "popup-state" })).toMatchObject({ ok: true, state: { current: { track: { id: youtubeTrack.id } } } });
});

it.each(["tab", "panel"] as const)("persists the panel's %s playback target through the settings listener", async playbackTarget => {
  const { chrome, data } = await startBackground({ settings: { ...defaultSettings, autoImport: true, playbackTarget: playbackTarget === "tab" ? "panel" : "tab" } });
  const previous = structuredClone(data.settings);
  const reply = vi.fn();
  chrome.runtime.onMessage.emit({ target: "background", type: "settings-update", settings: { playbackTarget } },
    { id: "test", url: `${chrome.runtime.getURL("player.html")}?panel=1#settings` }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
  expect(data.settings).toEqual({ ...previous, playbackTarget });
  expect(chrome.storage.local.set).toHaveBeenCalledWith(expect.objectContaining({ settings: data.settings }));
});

it.each([
  undefined, null, {}, { playbackTarget: "unknown" }, { playbackTarget: true },
  { playbackTarget: "panel", overlayEnabled: false }, { playbackTarget: "panel", ai: { mode: "none" } },
  { playbackTarget: "panel", extra: undefined }, ["panel"],
])("rejects invalid panel settings without saving (%j)", async settings => {
  const { chrome, data } = await startBackground();
  const previous = structuredClone(data.settings);
  chrome.storage.local.set.mockClear();
  const reply = vi.fn();
  chrome.runtime.onMessage.emit({ target: "background", type: "settings-update", settings } as DashboardRequest,
    { id: "test", url: chrome.runtime.getURL("player.html") }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: "errPlaybackTargetInvalid", error: expect.any(String) })));
  expect(data.settings).toEqual(previous);
  expect(chrome.storage.local.set).not.toHaveBeenCalled();
});

it("returns a panel storage failure and preserves the saved playback target", async () => {
  const { chrome, data } = await startBackground();
  chrome.storage.local.set.mockRejectedValueOnce(new Error("保存できませんでした。"));
  const reply = vi.fn();
  chrome.runtime.onMessage.emit({ target: "background", type: "settings-update", settings: { playbackTarget: "panel" } },
    { id: "test", url: chrome.runtime.getURL("player.html") }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: false, errorCode: "errActionFailed", error: "処理に失敗しました。時間をおいてお試しください。" }));
  expect(data.settings.playbackTarget).toBe("tab");
});

it.each([
  { id: "test", url: "https://example.test/player.html" },
  { id: "other-extension", url: "chrome-extension://test/player.html" },
  { id: "test", url: "chrome-extension://test/player.html.extra" },
  { id: "test" },
])("keeps ignoring settings updates from other senders (%j)", async sender => {
  const { chrome, data, popup } = await startBackground();
  const reply = vi.fn();
  chrome.runtime.onMessage.emit({ target: "background", type: "settings-update", settings: { playbackTarget: "panel" } }, sender, reply);
  await popup({ type: "popup-state" });
  expect(reply).not.toHaveBeenCalled();
  expect(data.settings.playbackTarget).toBe("tab");
});

it("retains popup and dashboard settings updates for keys beyond the panel's target", async () => {
  const { popup, dashboard, data } = await startBackground();
  expect(await popup({ type: "settings-update", settings: { overlayEnabled: false } })).toEqual({ ok: true });
  expect(data.settings.overlayEnabled).toBe(false);
  expect(await dashboard({ type: "settings-update", settings: { displayName: "fixture name" } })).toEqual({ ok: true });
  expect(data.settings.displayName).toBe("fixture name");
});

it("registers a side panel port without a tab or frame sender and stops on disconnect", async () => {
  const session: Record<string, unknown> = {};
  const { chrome, dashboard } = await startBackground({ library: [libraryEntry] }, {}, session);
  const port = {
    name: "player-panel", sender: { id: "test", url: chrome.runtime.getURL("player.html") },
    onMessage: event<[PanelInbound]>(), onDisconnect: event(), postMessage: vi.fn<(message: PanelOutbound) => void>(),
  };
  chrome.runtime.onConnect.emit(port);
  port.onMessage.emit({ type: "panel-ready" });
  await expect(dashboard({ type: "play", source: "library" })).resolves.toEqual({ ok: true });
  const load = port.postMessage.mock.calls.map(([message]) => message).find(message => message.type === "embed-load");
  expect(load?.videoId).toBe("dummyVid001");
  expect(chrome.tabs.create).not.toHaveBeenCalled();
  port.onMessage.emit({ type: "panel-event", generation: load!.generation,
    event: { type: "state", videoId: "dummyVid001", currentTime: 12, duration: 80, paused: false, ended: false } });
  await vi.waitFor(() => expect(session.playback).toMatchObject({ position: 12, playing: true }));
  port.onDisconnect.emit();
  await vi.waitFor(() => expect(session.playback).toMatchObject({ position: 12, playing: false }));
});

it("starts the mini-player in one pinned background tab by default", async () => {
  const { chrome, popup, overlayTab, youtubeTab } = await startBackground({ library: [{ ...libraryEntry, liked: true }] });
  const overlay = overlayTab();
  const reply = vi.fn();
  chrome.runtime.onMessage.emit({ target: "background", type: "start-playback" } as DashboardRequest, {
    id: "test", frameId: 0, tab: { id: 95, windowId: 7 } as chrome.tabs.Tab, url: "https://example.test/",
  }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
  expect(chrome.sidePanel.open).not.toHaveBeenCalled();
  // 返事とタブの作成の順は負荷によって前後するため、作成されるまで待つ
  await vi.waitFor(() => expect(chrome.tabs.create).toHaveBeenCalledExactlyOnceWith({ url: "https://www.youtube.com/watch?v=dummyVid001", active: false, pinned: true, windowId: 7 }), { timeout: 5_000 });
  expect(await popup({ type: "popup-state" })).toMatchObject({ state: { preparing: true, playing: false } });
  await vi.waitFor(() => expect(overlay.latestState()).toMatchObject({ state: { preparing: true } }));
  await Promise.all([popup({ type: "start-playback" }), popup({ type: "player-command", cmd: "toggle" })]);
  expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
  expect(chrome.tabs.update).not.toHaveBeenCalled();
  youtubeTab(101)({ type: "yt-state", videoId: "dummyVid001", playing: true, paused: false, ended: false, currentTime: 1, duration: 100 });
  await vi.waitFor(() => expect(overlay.latestState()).toMatchObject({ state: { preparing: false, playing: true } }));
});

it.each([false, true])("reuses the replacement player tab through the Chrome listener (cold worker %s)", async cold => {
  const session: Record<string, unknown> = { playerTabId: 101, playerOutput: "tab", playerWantsPlay: true };
  const second = { ...libraryEntry, track: { ...youtubeTrack, id: "yt:dummyVid002", youtubeId: "dummyVid002" } };
  const browser = await startBackground({
    library: [libraryEntry, second],
    player: { queue: [youtubeTrack, second.track], queueIndex: 0, source: "library" },
  }, {}, session, cold ? { addedId: 102, removedId: 101 } : undefined);
  if (!cold) browser.chrome.tabs.onReplaced.emit(102, 101);
  await vi.waitFor(() => expect(session.playerTabId).toBe(102));
  browser.youtubeTab(102)({ type: "yt-state", videoId: "dummyVid001", currentTime: 4, duration: 100,
    playing: true, paused: false, ended: false, meta: { title: "", channel: "", keywords: [] } });
  await vi.waitFor(() => expect(session.playback).toMatchObject({ playing: true, position: 4 }));
  await browser.popup({ type: "player-command", cmd: "next" });
  expect(browser.chrome.tabs.create).not.toHaveBeenCalled();
  expect(browser.chrome.tabs.update).toHaveBeenLastCalledWith(102, { url: "https://www.youtube.com/watch?v=dummyVid002", pinned: true });
});

it("cancels automatic return through onActivated after the user leaves and reselects the player", async () => {
  const session: Record<string, unknown> = {};
  const browser = await startBackground({ library: [{ ...libraryEntry, liked: true }] }, {}, session);
  let activeId = 95;
  browser.chrome.tabs.get.mockImplementation(async (id?: number) => ({
    id, active: id === activeId, windowId: 7, url: "https://www.youtube.com/watch?v=dummyVid001",
  }));
  browser.chrome.tabs.update.mockImplementation(async (id?: number, properties?: chrome.tabs.UpdateProperties) => {
    if (properties?.active) activeId = id!;
    return { id: id! };
  });
  const reply = vi.fn();
  browser.chrome.runtime.onMessage.emit({ target: "background", type: "start-playback" } as DashboardRequest, {
    id: "test", frameId: 0, tab: { id: 95, windowId: 7 } as chrome.tabs.Tab, url: "https://example.test/",
  }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
  await vi.advanceTimersByTimeAsync(2_500);
  await vi.waitFor(() => expect(browser.chrome.tabs.update).toHaveBeenCalledWith(101, { active: true }));
  activeId = 95;
  browser.chrome.tabs.onActivated.emit({ tabId: 95, windowId: 7 });
  activeId = 101;
  browser.chrome.tabs.onActivated.emit({ tabId: 101, windowId: 7 });
  browser.youtubeTab(101)({ type: "yt-state", videoId: "dummyVid001", currentTime: 4, duration: 100,
    playing: true, paused: false, ended: false, meta: { title: "", channel: "", keywords: [] } });
  await vi.waitFor(() => expect(session.playback).toMatchObject({ playing: true }));
  expect(browser.chrome.tabs.update.mock.calls).toEqual([[101, { active: true }]]);
});

it("starts in the side panel when the panel target is selected and waits for readiness", async () => {
  const { chrome, overlayTab } = await startBackground({ library: [{ ...libraryEntry, liked: true }], settings: { ...defaultSettings, playbackTarget: "panel" } });
  const overlay = overlayTab();
  await vi.waitFor(() => expect(overlay.latestState()).toMatchObject({ type: "state" }));
  const reply = vi.fn();
  chrome.runtime.onMessage.emit({ target: "background", type: "start-playback", playbackTarget: "panel" }, {
    id: "test", frameId: 0, tab: { id: 95, windowId: 7 } as chrome.tabs.Tab, url: "https://example.test/",
  }, reply);
  expect(chrome.sidePanel.open).toHaveBeenCalledWith({ windowId: 7 });
  expect(reply).not.toHaveBeenCalled();
  expect(chrome.tabs.create).not.toHaveBeenCalled();
  const panel = {
    name: "player-panel", sender: { id: "test", url: chrome.runtime.getURL("player.html") },
    onMessage: event<[PanelInbound]>(), onDisconnect: event(), postMessage: vi.fn<(message: PanelOutbound) => void>(),
  };
  chrome.runtime.onConnect.emit(panel);
  panel.onMessage.emit({ type: "panel-ready" });
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
  expect(panel.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "embed-load", videoId: "dummyVid001", playing: true }));
  expect(overlay.latestState()).not.toHaveProperty("overlayPlayback");
  expect(chrome.tabs.create).not.toHaveBeenCalled();
});

it.each(["API rejection", "no ready message"])("plays in a YouTube tab after %s", async (failure) => {
  const { chrome } = await startBackground({ library: [{ ...libraryEntry, liked: true }] });
  if (failure === "API rejection") chrome.sidePanel.open.mockRejectedValueOnce(new Error("panel unavailable"));
  const reply = vi.fn();
  chrome.runtime.onMessage.emit({ target: "background", type: "start-playback", playbackTarget: "panel" }, {
    id: "test", frameId: 0, tab: { id: 95, windowId: 7 } as chrome.tabs.Tab, url: "https://example.test/",
  }, reply);
  if (failure === "no ready message") await vi.advanceTimersByTimeAsync(2500);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
  expect(chrome.tabs.create).toHaveBeenCalledOnce();
  expect(chrome.tabs.create).toHaveBeenCalledWith({ url: "https://www.youtube.com/watch?v=dummyVid001", active: false, pinned: true, windowId: 7 });
});

const aiHttpSettings = { ...defaultSettings, ai: migrateAiSettings({ ...defaultAiSettings, mode: "http",
  baseUrl: "https://ai.example.invalid/v1", model: "dummy-model" }) };

function aiCompletion(content: string): Response {
  return Response.json({ choices: [{ message: { content } }] });
}

function mixFixture(friendCount = 2, tracksPerFriend = 12) {
  const friendState = emptyFriendState();
  for (let index = 0; index < friendCount; index++) {
    const did = `did:example:dummy-friend-${index}`;
    friendState.friends.push({ did, name: `テスト友人 ${index}`, addedAt: 1, online: false });
    friendState.libraries[did] = { rev: 1, receivedAt: 1, tracks: Array.from({ length: tracksPerFriend }, (_, trackIndex) => {
      const number = index * 100 + trackIndex;
      const youtubeId = `dummy${String(number).padStart(6, "0")}`;
      return { liked: true, plays: 3, track: { id: `yt:${youtubeId}`, youtubeId, title: `テスト曲 ${number}`, artist: `テスト歌手 ${number}`, tags: ["rock"] } };
    }) };
  }
  return { friendState, members: ["self", ...friendState.friends.map(friend => friend.did)] };
}

it("stores multiple local mixes, retains snapshots after friend removal, and deletes only the selected mix", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { friendState, members } = mixFixture();
  const { chrome, data, dashboard } = await startBackground({ friendState });
  const sentBefore = chrome.runtime.sendMessage.mock.calls.length;
  expect(await dashboard({ type: "mix-create", members, count: 20 })).toEqual({ ok: true });
  expect(await dashboard({ type: "mix-create", members, count: 30 })).toEqual({ ok: true });
  const [first, second] = data.mixes!;
  expect(first).toMatchObject({ members, ai: false, trackKeys: expect.any(Array), createdAt: expect.any(Number) });
  expect(first.trackKeys).toHaveLength(20);
  expect(second.trackKeys).toHaveLength(24);
  expect(data.mixTracks?.[second.id].count).toBe(30);
  expect(await dashboard({ type: "mix-rename", id: second.id, name: "完成\u0000ミックス" })).toEqual({ ok: true });

  const sender = { id: "test", url: chrome.runtime.getURL("offscreen.html") };
  const friend = friendState.friends[0];
  const replaced = structuredClone(friendState);
  replaced.libraries[friend.did].tracks.push({ ...replaced.libraries[friend.did].tracks[0], track: { ...youtubeTrack, title: "新しい曲" } });
  chrome.runtime.onMessage.emit({ target: "background", type: "friend-state", state: replaced }, sender, () => {});
  expect(await dashboard({ type: "mix-remake", id: second.id })).toEqual({ ok: true });
  expect(data.mixes?.[1]).toMatchObject({ id: second.id, createdAt: second.createdAt, name: "完成ミックス" });
  expect(data.mixes?.[1].trackKeys).toHaveLength(25);
  const ordered = data.mixes![1].trackKeys.map(key => data.mixTracks![second.id].tracks[key]);

  replaced.friends.shift();
  delete replaced.libraries[friend.did];
  chrome.runtime.onMessage.emit({ target: "background", type: "friend-state", state: replaced }, sender, () => {});
  expect(await dashboard({ type: "mix-remake", id: second.id })).toMatchObject({ ok: false, error: expect.stringContaining("解除されたメンバー") });
  expect(fetch).not.toHaveBeenCalled();
  expect(chrome.runtime.sendMessage.mock.calls.slice(sentBefore)).toHaveLength(0);
  Object.assign(chrome.tabs, { create: vi.fn().mockResolvedValue({ id: 17 }) });
  expect(await dashboard({ type: "play", source: `mix:${second.id}` })).toEqual({ ok: true });
  expect(data.player).toEqual({ source: `mix:${second.id}`, queue: ordered, queueIndex: 0 });
  expect(await dashboard({ type: "mix-delete", id: second.id })).toEqual({ ok: true });
  expect(data.mixes).toEqual([first]);
  expect(Object.keys(data.mixTracks!)).toEqual([first.id]);
});

const playlistTracks = [1, 2, 3, 4].map(number => {
  const youtubeId = `dummyVid00${number}`;
  return { id: `yt:${youtubeId}`, youtubeId, title: `Playlist Track ${number}`, artist: "Test Artist", tags: [] };
});

it("lists saved playlists in popup state and only accepts valid playlist playback sources", async () => {
  const { chrome, data, dashboard, popup } = await startBackground();
  expect(await popup({ type: "popup-state" })).toMatchObject({ ok: true, playlists: [] });
  const tracks = playlistTracks.slice(0, 2);
  expect(await dashboard({ type: "playlist-create", name: "好きな曲", tracks })).toMatchObject({ ok: true });
  expect(await dashboard({ type: "playlist-create", name: "空のリスト" })).toMatchObject({ ok: true });
  const [id, emptyId] = Object.keys(data.playlists!.items);
  expect(await popup({ type: "popup-state" })).toMatchObject({ ok: true, playlists: [
    { id, name: "好きな曲", trackCount: 2 }, { id: emptyId, name: "空のリスト", trackCount: 0 },
  ] });
  expect(await popup({ type: "play", source: `playlist:${id}`, playbackTarget: "tab", windowId: 2 })).toEqual({ ok: true });
  expect(chrome.tabs.query).toHaveBeenCalledWith({ active: true, windowId: 2 });
  expect(data.player).toEqual({ source: `playlist:${id}`, queue: tracks, queueIndex: 0 });
  for (const source of ["playlist:", "playlist:missing", "playlist:constructor", `playlist:${emptyId}`, "library", "mix:other", null, 123]) {
    expect(await popup({ type: "play", source } as never)).toMatchObject({ ok: false });
  }
  expect(data.player).toEqual({ source: `playlist:${id}`, queue: tracks, queueIndex: 0 });
});

it("plays playlist snapshots in order, shuffles a copy, and can start at a selected song", async () => {
  const { chrome, data, dashboard } = await startBackground();
  Object.assign(chrome.tabs, { update: vi.fn().mockResolvedValue({ id: 101 }) });
  const tracks = playlistTracks.slice(0, 3);
  expect(await dashboard({ type: "playlist-create", name: "テスト用", tracks })).toMatchObject({ ok: true });
  const [id] = Object.keys(data.playlists!.items);
  expect(await dashboard({ type: "play", source: `playlist:${id}` })).toEqual({ ok: true });
  expect(data.player).toEqual({ source: `playlist:${id}`, queue: tracks, queueIndex: 0 });
  expect(await dashboard({ type: "play", source: `playlist:${id}`, trackId: tracks[1].id })).toEqual({ ok: true });
  expect(data.player?.queueIndex).toBe(1);
  expect(await dashboard({ type: "play", source: `playlist:${id}`, index: 2 })).toEqual({ ok: true });
  expect(data.player?.queueIndex).toBe(2);
  expect(await dashboard({ type: "play", source: `playlist:${id}`, index: 3 })).toMatchObject({ ok: false });
  const random = vi.spyOn(Math, "random").mockReturnValue(0);
  try {
    expect(await dashboard({ type: "play", source: `playlist:${id}`, shuffle: true })).toEqual({ ok: true });
  } finally { random.mockRestore(); }
  expect(data.player).toMatchObject({ queue: [tracks[1], tracks[2], tracks[0]], queueIndex: 0, playlistShuffled: true });
  expect(data.playlists!.items[id].tracks).toEqual(tracks);
  expect(data.library ?? []).toEqual([]);
});

it("reconciles live edits atomically and continues playing the same song after deletion", async () => {
  const { chrome, data, dashboard, popup, youtubeTab } = await startBackground();
  const update = vi.fn().mockResolvedValue({ id: 101 });
  Object.assign(chrome.tabs, { update });
  const [first, current, third, added] = playlistTracks;
  await dashboard({ type: "playlist-create", name: "最初の名前", tracks: [first, current, third] });
  const [id] = Object.keys(data.playlists!.items);
  await dashboard({ type: "play", source: `playlist:${id}`, index: 1 });
  youtubeTab(101)({
    type: "yt-state", videoId: current.youtubeId, currentTime: 12, duration: 100, paused: false, ended: false,
    meta: { title: current.title, channel: current.artist, keywords: [] },
  });
  const popupState = () => popup({ type: "popup-state" });
  const playing = { current: { track: current }, position: 12, playing: true };
  expect(await popupState()).toMatchObject({ ok: true, state: { ...playing, sourceName: "最初の名前" } });
  expect(await dashboard({ type: "playlist-update", id, name: "更新後" })).toMatchObject({ ok: true });
  expect(await dashboard({ type: "playlist-reorder", id, from: 2, to: 0 })).toMatchObject({ ok: true });
  expect(data.player).toMatchObject({ queue: [third, first, current], queueIndex: 2 });
  expect(await dashboard({ type: "playlist-add", id, tracks: [added] })).toMatchObject({ ok: true });
  expect(data.player?.queue).toEqual([third, first, current, added]);
  expect(await dashboard({ type: "playlist-remove", id, index: 2 })).toMatchObject({ ok: true });
  expect(data.player).toMatchObject({ queue: [third, first, current, added], queueIndex: 2, playlistRetained: true });
  expect(data.playlists!.items[id].tracks).toEqual([third, first, added]);
  expect(await popupState()).toMatchObject({ state: { ...playing, sourceName: "更新後" } });
  expect(await dashboard({ type: "playlist-delete", id })).toMatchObject({ ok: true, deletedAt: expect.any(Number) });
  expect(chrome.storage.local.set.mock.lastCall?.[0]).toMatchObject({
    playlists: { items: {}, deleted: { [id]: expect.any(Number) } },
    player: { source: "mix", queue: [third, first, current, added] },
  });
  expect(await popupState()).toMatchObject({ state: { ...playing, sourceName: undefined } });
  expect(update).not.toHaveBeenCalled();
  await popup({ type: "player-command", cmd: "next" });
  expect(data.player).toEqual({ source: "mix", queue: [third, first, added], queueIndex: 2 });
  expect(update).toHaveBeenCalledWith(101, expect.objectContaining({ url: expect.stringContaining(added.youtubeId) }));
});

it("advances on YouTube end after deleting the current playlist track and an earlier track", async () => {
  const { chrome, data, dashboard, youtubeTab } = await startBackground();
  const update = vi.fn().mockResolvedValue({ id: 101 });
  Object.assign(chrome.tabs, { update });
  const [, preceding, current, successor] = playlistTracks;
  await dashboard({ type: "playlist-create", name: "連続削除", tracks: playlistTracks });
  const [id] = Object.keys(data.playlists!.items);
  await dashboard({ type: "play", source: `playlist:${id}`, index: 2 });
  await dashboard({ type: "playlist-remove", id, index: 2 });
  await dashboard({ type: "playlist-remove", id, index: 0 });

  youtubeTab(101)({ type: "yt-ended", videoId: current.youtubeId });

  await vi.waitFor(() => expect(data.player).toMatchObject({ queue: [preceding, successor], queueIndex: 1 }));
  expect(update).toHaveBeenCalledWith(101, expect.objectContaining({ url: expect.stringContaining(successor.youtubeId) }));
});

it.each([false, true])("closes the playback tab when a retained playlist leaves an empty queue (earlier track: %s)", async earlier => {
  const { chrome, data, dashboard, popup, youtubeTab } = await startBackground();
  const [first, current] = playlistTracks;
  await dashboard({ type: "playlist-create", name: "最後の曲", tracks: earlier ? [first, current] : [current] });
  const [id] = Object.keys(data.playlists!.items);
  await dashboard({ type: "play", source: `playlist:${id}`, index: earlier ? 1 : 0 });
  const youtube = youtubeTab(101);
  youtube({ type: "yt-state", videoId: current.youtubeId, currentTime: 10, duration: 60, paused: false, ended: false });
  await dashboard({ type: "playlist-remove", id, index: earlier ? 1 : 0 });
  youtube({ type: "yt-ended", videoId: current.youtubeId });
  if (earlier) {
    expect(await popup({ type: "popup-state" })).toMatchObject({ state: { queueIndex: -1, queueLength: 1 } });
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
    await dashboard({ type: "playlist-remove", id, index: 0 });
  }
  expect(await popup({ type: "popup-state" })).toMatchObject({ state: { queueLength: 0, playing: false, playerTabOpen: false } });
  expect(data.player?.queue).toEqual([]);
  expect(chrome.tabs.remove).toHaveBeenCalledWith(101);
});

it("keeps surviving shuffled tracks in queue order and adopts an explicitly edited order", async () => {
  const { data, dashboard } = await startBackground();
  const [first, current, third, added] = playlistTracks;
  await dashboard({ type: "playlist-create", name: "シャッフル", tracks: [first, current, third] });
  const [id] = Object.keys(data.playlists!.items);
  const random = vi.spyOn(Math, "random").mockReturnValue(0);
  try { await dashboard({ type: "play", source: `playlist:${id}`, shuffle: true }); }
  finally { random.mockRestore(); }
  await dashboard({ type: "playlist-add", id, tracks: [added] });
  expect(data.player).toMatchObject({ queue: [current, third, first, added], queueIndex: 0, playlistShuffled: true });
  await dashboard({ type: "playlist-remove", id, index: 2 });
  expect(data.player).toMatchObject({ queue: [current, first, added], queueIndex: 0, playlistShuffled: true });
  await dashboard({ type: "playlist-reorder", id, from: 2, to: 0 });
  expect(data.player).toEqual({ source: `playlist:${id}`, queue: [added, first, current], queueIndex: 2 });
});

it("defaults the prune boundary when reading a legacy playlist store", async () => {
  const legacy = { items: {}, deleted: { "dummy-legacy": 100 } };
  vi.stubGlobal("chrome", { storage: { local: { get: async () => ({ playlists: legacy }) } } });
  expect((await readLocal()).playlists).toEqual({ ...legacy, prunedBefore: 0 });
});

it("persists the playlist prune boundary at worker startup and during the existing expiry alarm", async () => {
  const now = Date.now();
  const expired = now - PLAYLIST_TOMBSTONE_TTL;
  const recent = expired + 60_000;
  const { chrome, data, popup } = await startBackground({
    playlists: { items: {}, deleted: { "dummy-expired": expired, "dummy-keep": recent }, prunedBefore: 0 },
  });
  expect(data.playlists).toEqual({ items: {}, deleted: { "dummy-keep": recent }, prunedBefore: expired + 1 });
  vi.setSystemTime(now + 60_000);
  chrome.alarms.onAlarm.emit({ name: "peer-expiry" });
  await popup({ type: "popup-state" });
  expect(data.playlists).toEqual({ items: {}, deleted: {}, prunedBefore: recent + 1 });
});

it("persists library tombstone pruning at startup and on the expiry alarm", async () => {
  const now = Date.now();
  const cutoff = now - LIBRARY_TOMBSTONE_TTL;
  const { chrome, data, popup } = await startBackground({ libraryDeleted: { "dummy-expired": cutoff - 1, "dummy-keep": cutoff } });
  expect(data.libraryDeleted).toEqual({ "dummy-keep": cutoff });
  expect(data.libraryPrunedBefore).toBe(cutoff);

  vi.setSystemTime(now + 1);
  chrome.alarms.onAlarm.emit({ name: "peer-expiry" });
  await popup({ type: "popup-state" });
  expect(data.libraryDeleted).toEqual({});
  expect(data.libraryPrunedBefore).toBe(cutoff + 1);
});

it("uses validated AI choices, fills a partial order, and shares only the permitted music fields", async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(aiCompletion(JSON.stringify({ title: "\u0001" + "曲".repeat(50), description: "説明", order: [2] })))
    .mockResolvedValueOnce(aiCompletion('{"title":"壊れた案","description":"","order":[1,1]}'));
  vi.stubGlobal("fetch", request);
  const { friendState, members } = mixFixture();
  const { data, dashboard } = await startBackground({ settings: aiHttpSettings, friendState });
  expect(await dashboard({ type: "mix-create", members, count: 20 })).toEqual({ ok: true });
  const prompt: string = JSON.parse(request.mock.calls[0][1]?.body as string).messages[0].content;
  expect(prompt).toContain("テスト友人 0");
  expect(prompt).toContain("テスト曲");
  expect(prompt).toContain("rock");
  for (const did of members.slice(1)) expect(prompt).not.toContain(did);
  expect(prompt).not.toContain("dummy000000");
  expect(data.mixes?.[0]).toMatchObject({ ai: true, name: "曲".repeat(40), description: "説明" });
  expect(new Set(data.mixes?.[0].trackKeys).size).toBe(20);
  expect(await dashboard({ type: "mix-create", members, count: 20 })).toEqual({ ok: true });
  expect(data.mixes?.[1]).toMatchObject({ ai: false, name: "フレンドミックス 1" });
  expect(data.mixes?.[1].trackKeys).toHaveLength(20);
  expect(data.aiRequestTimes).toHaveLength(2);
});

it("excludes friend-hidden music from the mix AI request and saved tracks", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(aiCompletion('{"title":"テストミックス","description":"","order":[1]}'));
  vi.stubGlobal("fetch", request);
  const { friendState, members } = mixFixture(1, 2);
  const visible = { ...libraryEntry, aiCheckedAt: 1 };
  const hidden: LibraryEntry = {
    ...visible, friendHidden: true, liked: true, plays: 100,
    track: { id: "dummy-hidden", title: "Hidden Song", artist: "Hidden Artist", tags: ["hidden-tag"] },
  };
  const { data, dashboard } = await startBackground({ settings: aiHttpSettings, friendState, library: [visible, hidden] });

  expect(await dashboard({ type: "mix-create", members, count: 20 })).toEqual({ ok: true });
  expect(request).toHaveBeenCalledTimes(1);
  const prompt: string = JSON.parse(request.mock.calls[0][1]?.body as string).messages[0].content;
  const payload = JSON.parse(prompt.slice(prompt.indexOf('{"count"')));
  expect(payload.members[0][1]).toEqual(["rock"]);
  expect(payload.candidates).toHaveLength(3);
  expect(payload.candidates).toContainEqual([expect.any(Number), "Track", "Artist", ["rock"], [0]]);
  for (const text of [hidden.track.title, hidden.track.artist, ...hidden.track.tags]) expect(prompt).not.toContain(text);
  const [mix] = data.mixes!;
  expect(mix.trackKeys).toHaveLength(3);
  expect(mix.trackKeys).toContain(visible.track.id);
  expect(data.mixTracks![mix.id].tracks).not.toHaveProperty(hidden.track.id);
});

it("waits for the tagging request and shares its hourly rate limit", async () => {
  const first = deferred<Response>();
  const request = vi.fn<typeof fetch>().mockReturnValueOnce(first.promise);
  vi.stubGlobal("fetch", request);
  const { friendState, members } = mixFixture();
  const { data, dashboard } = await startBackground({
    settings: aiHttpSettings, friendState, library: [eligibleEntry], aiRequestTimes: Array(59).fill(Date.now() - 100),
  });
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  const creating = dashboard({ type: "mix-create", members, count: 20 });
  await vi.advanceTimersByTimeAsync(10);
  expect(data.mixes).toBeUndefined();
  first.resolve(aiCompletion('{"tracks":[{"i":0,"tags":["j-pop"]}]}'));
  expect(await creating).toEqual({ ok: true });
  expect(request).toHaveBeenCalledTimes(1);
  expect(data.aiRequestTimes).toHaveLength(60);
  expect(data.mixes?.[0].ai).toBe(false);
});

it("uses the AI room for mixes and cannot restore a mix deleted during an AI remake", async () => {
  const { friendState, members } = mixFixture();
  const { chrome, data, dashboard } = await startBackground({ friendState,
    settings: { ...defaultSettings, ai: migrateAiSettings({ ...defaultAiSettings, mode: "room", roomId: "dummy-room" }) },
    aiStatus: { roomStatus: "online", providers: [{ peerId: "dummy-peer", models: ["dummy-model"] }] },
  });
  const remake = deferred<{ ok: true; content: string }>();
  const content = '{"title":"ルームミックス","description":"","order":[1]}';
  const roomRequest = vi.fn().mockResolvedValueOnce({ ok: true, content }).mockReturnValueOnce(remake.promise);
  chrome.runtime.sendMessage.mockImplementation(message => message.type === "ai-request" ? roomRequest(message) : Promise.resolve({ ok: true }));
  expect(await dashboard({ type: "mix-create", members, count: 20 })).toEqual({ ok: true });
  expect(roomRequest).toHaveBeenCalledWith(expect.objectContaining({ roomId: "dummy-room", type: "ai-request" }));
  const { id } = data.mixes![0];
  expect(data.mixes![0]).toMatchObject({ ai: true, name: "ルームミックス" });
  const pending = dashboard({ type: "mix-remake", id });
  await vi.waitFor(() => expect(roomRequest).toHaveBeenCalledTimes(2));
  expect(await dashboard({ type: "mix-delete", id })).toEqual({ ok: true });
  remake.resolve({ ok: true, content });
  expect(await pending).toMatchObject({ ok: false });
  expect(data.mixes).toEqual([]);
  expect(data.mixTracks).toEqual({});
  expect(data.aiStatus?.running).toBe(false);
});

it("returns the MistaiError code to the dashboard without the upstream response body", async () => {
  const { data, dashboard } = await startBackground();
  const fetchImpl = vi.fn(async () => new Response("private upstream detail", { status: 401 }));
  vi.stubGlobal("fetch", fetchImpl);
  const response = await dashboard({
    type: "ai-models", baseUrl: "https://ai.example.invalid/v1", consent: true, aiRevision: data.settings!.ai.updatedAt,
  });
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(response).toEqual({ ok: false, code: "UPSTREAM_HTTP_ERROR", error: MESSAGES_JA.errors.UPSTREAM_HTTP_ERROR });
});

it.each(["ai-models", "ai-probe-mistl"] as const)("returns safe origin permission guidance through the %s RPC", async type => {
  const origin = "chrome-extension://cchepdchomekhaciimneaklbbkkjcghi";
  vi.stubGlobal("location", { origin });
  const { data, dashboard } = await startBackground();
  const request = vi.fn(async () => Response.json({ error: { message: "origin not allowed" } }, { status: 403 }));
  vi.stubGlobal("fetch", request);
  const consent = { consent: true as const, aiRevision: data.settings!.ai.updatedAt };
  const response = await dashboard(type === "ai-models"
    ? { type, baseUrl: "http://127.0.0.1:6478/v1", ...consent }
    : { type, ...consent });
  expect(request).toHaveBeenCalledOnce();
  expect(response).toEqual({ ok: false, code: "MISTL_ORIGIN_NOT_ALLOWED",
    error: `mistl がこの拡張機能からの接続を許可していません。mistl の ai.api_allowed_origins に ${origin} を追加してください` });
  expect(JSON.stringify(response)).not.toContain("origin not allowed");
});

it("keeps a non-loopback model catalog 403 generic even with the mistl guard body", async () => {
  const { data, dashboard } = await startBackground();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "origin not allowed" } }, { status: 403 })));
  expect(await dashboard({ type: "ai-models", baseUrl: "https://ai.example.invalid/v1", consent: true,
    aiRevision: data.settings!.ai.updatedAt })).toEqual({ ok: false, code: "UPSTREAM_HTTP_ERROR",
    error: MESSAGES_JA.errors.UPSTREAM_HTTP_ERROR });
});

it.each(["tagging", "mix"] as const)("persists safe origin permission status for %s failures", async task => {
  const origin = "chrome-extension://cchepdchomekhaciimneaklbbkkjcghi";
  vi.stubGlobal("location", { origin });
  const request = vi.fn(async () => Response.json({ error: { message: "origin not allowed" } }, { status: 403 }));
  vi.stubGlobal("fetch", request);
  const settings = { ...defaultSettings, ai: migrateAiSettings({ ...defaultAiSettings, mode: "http",
    baseUrl: "http://127.0.0.1:6478/v1", model: "dummy-model" }) };
  const { friendState, members } = mixFixture();
  const { data, dashboard } = await startBackground({ settings,
    ...(task === "tagging" ? { library: [eligibleEntry] } : { friendState }) });
  if (task === "mix") expect(await dashboard({ type: "mix-create", members, count: 20 })).toEqual({ ok: true });
  await vi.waitFor(() => expect(data.aiStatus).toMatchObject({ errorCode: "MISTL_ORIGIN_NOT_ALLOWED",
    error: `mistl がこの拡張機能からの接続を許可していません。mistl の ai.api_allowed_origins に ${origin} を追加してください` }));
  expect(request).toHaveBeenCalledOnce();
  expect(JSON.stringify(data.aiStatus)).not.toContain("origin not allowed");
  if (task === "mix") expect(data.mixes?.[0].ai).toBe(false);
});

it("never sends an AI request with AI disabled, including on an enrichment alarm or manual action", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  const { chrome, dashboard, data } = await startBackground({ library: [libraryEntry] });
  expect(await dashboard({ type: "ai-tag-now" })).toMatchObject({ ok: false });
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.advanceTimersByTimeAsync(100);
  expect(send).not.toHaveBeenCalled();
  expect(chrome.runtime.sendMessage.mock.calls.map(([message]) => message.type).filter(type => type !== "friend-publish")).toEqual(["publish"]);
  expect(data.library?.[0].aiCheckedAt).toBeUndefined();
});

it("reports no tagging targets after the manual dashboard command", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const { data, dashboard } = await startBackground({ settings: aiHttpSettings });
  expect(await dashboard({ type: "ai-tag-now" })).toEqual({ ok: true });
  await vi.waitFor(() => expect(data.aiStatus?.tagging).toEqual({ state: "empty", total: 0, processed: 0 }));
  expect(request).not.toHaveBeenCalled();
});

it("waits for the info check before counting manual tagging targets", async () => {
  const request = vi.fn<typeof fetch>(async () => aiCompletion('{"tracks":[{"i":0,"tags":["j-pop"]}]}'));
  vi.stubGlobal("fetch", request);
  const enrichment = deferred<Track>();
  vi.mocked(enrichKeyless).mockReturnValueOnce(enrichment.promise);
  const { chrome, data, dashboard } = await startBackground({
    settings: aiHttpSettings, library: [{ ...eligibleEntry, metaCheckedAt: undefined }],
  });
  expect(await dashboard({ type: "ai-tag-now" })).toEqual({ ok: true });
  enrichment.resolve({ ...youtubeTrack, tags: [] });
  await vi.waitFor(() => expect(data.aiStatus?.tagging).toEqual({ state: "completed", total: 1, processed: 1 }));
  const states = chrome.storage.local.set.mock.calls.map(([patch]) => (patch as Partial<LocalData>).aiStatus?.tagging?.state);
  expect(states).not.toContain("empty");
  expect(request).toHaveBeenCalledOnce();
});

it("includes songs whose info check failed only when tagging is requested manually", async () => {
  const request = vi.fn<typeof fetch>(async () => aiCompletion('{"tracks":[{"i":0,"tags":["j-pop"]}]}'));
  vi.stubGlobal("fetch", request);
  // MusicBrainz returning 503 leaves the info check incomplete.
  vi.mocked(enrichKeyless).mockRejectedValue(new MetadataError("MusicBrainz", 503));
  const { data, dashboard } = await startBackground({
    settings: aiHttpSettings, library: [{ ...eligibleEntry, metaCheckedAt: undefined }],
  });
  await vi.waitFor(() => expect(enrichKeyless).toHaveBeenCalled());
  await vi.advanceTimersByTimeAsync(20);
  expect(request).not.toHaveBeenCalled();
  expect(await dashboard({ type: "ai-tag-now" })).toEqual({ ok: true });
  await vi.waitFor(() => expect(data.aiStatus?.tagging).toEqual({ state: "completed", total: 1, processed: 1 }));
  expect(request).toHaveBeenCalledOnce();
  expect(data.library?.[0].metaCheckedAt).toBeUndefined();
  expect(data.library?.[0].aiCheckedAt).toEqual(expect.any(Number));
  vi.mocked(enrichKeyless).mockReset();
  vi.mocked(enrichKeyless).mockImplementation(async (track) => track);
});

it("includes the background tagging HTTP request in the developer diagnostics snapshot", async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => aiCompletion('{"tracks":[{"i":0,"tags":["j-pop"]}]}'));
  vi.stubGlobal("fetch", fetchImpl);
  const settings = { ...aiHttpSettings, aiTaggingEnabled: false, showDeveloperInfo: true,
    ai: migrateAiSettings({ ...defaultAiSettings, mode: "http", baseUrl: "http://127.0.0.1:6478/v1",
      apiKey: "dummy-private-key", model: "dummy-private-model" }) };
  const track = { ...eligibleEntry.track, title: "dummy-private-title" };
  const { chrome, data, dashboard } = await startBackground({ settings, library: [{ ...eligibleEntry, track }] });
  const diagnostics = { target: "background", type: "network-diagnostics" } as const;
  const send = (request: NetworkDiagnosticsRequest) => new Promise<NetworkDiagnosticsResult>(resolve => chrome.runtime.onMessage.emit(
    request, { id: "test", url: chrome.runtime.getURL("dashboard.html#settings") }, result => resolve(result as NetworkDiagnosticsResult)));
  expect(await send({ ...diagnostics, action: "configure", enabled: true })).toMatchObject({ enabled: true });
  await dashboard({ type: "settings-update", settings: { aiTaggingEnabled: true } });
  await vi.waitFor(() => expect(data.aiStatus?.tagging).toMatchObject({ state: "completed", processed: 1 }));
  const snapshot = await send({ ...diagnostics, action: "snapshot" });
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(snapshot.entries).toContainEqual(expect.objectContaining({ source: "background", kind: "http",
    details: { event: "request", host: "local-endpoint", path: "ai-chat", method: "POST", statusCode: 200,
      durationMs: expect.any(Number), reason: "ok" } }));
  expect(JSON.stringify(snapshot)).not.toMatch(/dummy-private|127\.0\.0\.1|6478|Authorization/);
});

it("clears persisted running tagging progress when the background restarts", async () => {
  const { data } = await startBackground({ aiStatus: { providers: [], running: true,
    tagging: { state: "running", total: 3, processed: 1 } } });
  expect(data.aiStatus).toMatchObject({ running: false, tagging: { state: "cancelled", total: 3, processed: 1 } });
});

it("pauses in-flight AI tagging from the popup and resumes with the same configuration", async () => {
  const response = deferred<Response>();
  const tagged = '{"tracks":[{"i":0,"tags":["j-pop"]}]}';
  const request = vi.fn<typeof fetch>()
    .mockReturnValueOnce(response.promise)
    .mockResolvedValueOnce(aiCompletion(tagged));
  vi.stubGlobal("fetch", request);
  const { data, popup, dashboard } = await startBackground({ settings: aiHttpSettings, library: [eligibleEntry] });
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(await popup({ type: "settings-update", settings: { aiTaggingEnabled: false } })).toEqual({ ok: true });
  expect(await dashboard({ type: "ai-tag-now" })).toMatchObject({ ok: false });
  expect(data.settings?.ai).toEqual(aiHttpSettings.ai);
  response.resolve(aiCompletion(tagged));
  await vi.waitFor(() => expect(data.aiStatus?.running).toBe(false));
  expect(data.library?.[0].aiCheckedAt).toBeUndefined();
  expect(await popup({ type: "settings-update", settings: { aiTaggingEnabled: true } })).toEqual({ ok: true });
  await vi.waitFor(() => expect(data.library?.[0].track.tags).toContain("j-pop"));
  expect(request).toHaveBeenCalledTimes(2);
});

it("runs AI after keyless metadata, retries malformed JSON once, and reuses the ta cache", async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(aiCompletion("{broken"))
    .mockResolvedValueOnce(aiCompletion('{"tracks":[{"i":0,"tags":["j-pop","upbeat"]}]}'));
  vi.stubGlobal("fetch", request);
  vi.mocked(enrichKeyless).mockResolvedValueOnce({ ...youtubeTrack, tags: ["jazz"] });
  const { data, dashboard, chrome } = await startBackground({
    settings: aiHttpSettings, library: [{ ...eligibleEntry, metaCheckedAt: undefined }],
  });
  await vi.waitFor(() => expect(data.library?.[0].aiCheckedAt).toEqual(expect.any(Number)));
  expect(request).toHaveBeenCalledTimes(2);
  expect(data.aiRequestTimes).toHaveLength(2);
  const body = JSON.parse(request.mock.calls[0][1]?.body as string);
  expect(JSON.parse(body.messages[1].content).tracks[0].tags).toEqual(["rock", "jazz"]);
  expect(data.library?.[0].track.tags).toEqual(["rock", "jazz", "j-pop", "upbeat"]);
  expect(data.aiTagCache?.["ta:artist|track"].tags).toEqual(["j-pop", "upbeat"]);

  await dashboard({ type: "library-remove", trackId: youtubeTrack.id });
  await dashboard({ type: "library-add", track: youtubeTrack });
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.waitFor(() => expect(data.library?.[0].aiCheckedAt).toEqual(expect.any(Number)));
  expect(data.library?.[0].track.tags).toEqual(["rock", "j-pop", "upbeat"]);
  expect(request).toHaveBeenCalledTimes(2);
});

it("resolves old cached AI tags when adding them to a track", async () => {
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", request);
  const stored = { checkedAt: 123, tags: ["lofi", "rnb", "lo-fi"] };
  const { data } = await startBackground({
    settings: aiHttpSettings, library: [eligibleEntry], aiTagCache: { "ta:artist|track": stored },
  });
  await vi.waitFor(() => expect(data.library?.[0].aiCheckedAt).toBe(123));
  expect(data.library?.[0].track.tags).toEqual(["rock", "lo-fi", "r&b"]);
  expect(data.aiTagCache?.["ta:artist|track"]).toEqual(stored);
  expect(request).not.toHaveBeenCalled();
});

it("adopts an iTunes name only when the original video supports the proposal", async () => {
  const raw = { ...youtubeTrack, artist: "Dummy Singer", title: "Dummy Song (Audio)" };
  const other = { ...youtubeTrack, id: "yt:dummyVid002", youtubeId: "dummyVid002", title: "Another Track" };
  const rejected = { ...youtubeTrack, id: "yt:dummyVid003", youtubeId: "dummyVid003", title: "Unknown Song (Audio)", artist: "Unknown Singer" };
  const unrelated = { ...youtubeTrack, id: "yt:dummyVid004", youtubeId: "dummyVid004", title: "Unrelated Video", artist: "Unrelated Channel" };
  const completion = aiCompletion(JSON.stringify({ tracks: [
    { i: 0, tags: ["j-rock"], artist: "Dummy Singer", title: "Dummy Song" },
    { i: 1, tags: ["pop"], artist: "Ignored Artist", title: "Ignored Title" },
    { i: 2, tags: ["jazz"], artist: "Unknown Singer", title: "Unknown Song" },
    { i: 3, tags: ["pop"], artist: other.artist, title: other.title },
  ] }));
  const request = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "ai.example.invalid") return completion;
    const term = url.searchParams.get("term");
    const results = term?.includes("Unknown Song") ? [{ trackName: "Unknown Song", artistName: "Wrong Artist" }]
      : term?.includes(other.title) ? [{ trackName: other.title, artistName: other.artist }]
      : [{ trackName: "Dummy Song", artistName: "Dummy Singer" }];
    return Response.json({ results });
  });
  vi.stubGlobal("fetch", request);
  const { data } = await startBackground({
    settings: aiHttpSettings, library: [
      { ...eligibleEntry, track: raw, aiTitleFallback: true },
      { ...eligibleEntry, track: other, addedAt: 2 },
      { ...eligibleEntry, track: rejected, addedAt: 3, aiTitleFallback: true },
      { ...eligibleEntry, track: unrelated, addedAt: 4, aiTitleFallback: true },
    ],
  });
  await vi.waitFor(() => expect(data.library?.filter(entry => entry.aiNameCheckedAt !== undefined)).toHaveLength(3), { timeout: 5000 });
  expect(request).toHaveBeenCalledTimes(3);
  expect(data.library?.map(({ track }) => [track.artist, track.title])).toEqual([
    ["Dummy Singer", "Dummy Song"], ["Artist", "Another Track"], ["Unknown Singer", "Unknown Song (Audio)"],
    ["Unrelated Channel", "Unrelated Video"],
  ]);
  expect(data.library?.[0].aiTitleFallback).toBeUndefined();
  expect(data.library?.[2].track.tags).toContain("jazz");
  expect(data.library?.[3].track.tags).toContain("pop");
});

it("retries a persisted iTunes lookup after backoff and worker restart without re-requesting AI tags", async () => {
  const tagRequest = vi.fn(() => aiCompletion('{"tracks":[{"i":0,"tags":["j-rock"],"artist":"Dummy Official","title":"Dummy Song"}]}'));
  const itunesRequest = vi.fn()
    .mockRejectedValueOnce(new TypeError("temporary network failure"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ results: [{ trackName: "Dummy Song", artistName: "Dummy Official", trackTimeMillis: 180_000 }] }));
  vi.stubGlobal("fetch", vi.fn((input) => new URL(String(input)).hostname === "ai.example.invalid" ? tagRequest() : itunesRequest()));
  vi.mocked(fetchYouTubeTrack).mockResolvedValueOnce({
    ...youtubeTrack, title: "Dummy Song", artist: "Dummy", durationSec: 180, aiTitleFallback: true,
    aiVideoSource: { title: "Dummy Song (Official Video)", channel: "Dummy Official" },
  });
  const first = await startBackground({ settings: aiHttpSettings });
  expect(await first.dashboard({ type: "library-add", url: "https://www.youtube.com/watch?v=dummyVid001" })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(first.data.library?.[0].aiNameLookup?.failures).toBe(1));
  const { aiCheckedAt, aiNameLookup } = first.data.library![0];
  expect(aiCheckedAt).toEqual(expect.any(Number));
  expect(first.data.library?.[0].aiNameCheckedAt).toBeUndefined();
  expect(first.data.library?.[0].aiVideoSource?.channel).toBe("Dummy Official");
  expect(first.data.library?.[0].track.tags).toContain("j-rock");
  expect(aiNameLookup?.retryAt).toBe(first.data.aiStatus!.lastFailureAt! + 30_000);

  vi.clearAllTimers();
  vi.resetModules();
  const { data, chrome, dashboard } = await startBackground(first.data);
  await dashboard({ type: "ai-tag-now" });
  await vi.advanceTimersByTimeAsync(100);
  expect(itunesRequest).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(aiNameLookup!.retryAt - Date.now());
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.waitFor(() => expect(data.library?.[0].aiNameLookup?.failures).toBe(2));
  const retryAt = data.library![0].aiNameLookup!.retryAt;
  expect(retryAt).toBe(data.aiStatus!.lastFailureAt! + 60_000);
  expect(data.library?.[0].aiNameCheckedAt).toBeUndefined();
  expect(await dashboard({ type: "library-update", trackId: youtubeTrack.id, patch: { tags: ["jazz"] } })).toMatchObject({ ok: true });
  await vi.advanceTimersByTimeAsync(retryAt - Date.now());
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.waitFor(() => expect(data.library?.[0].aiNameCheckedAt).toEqual(expect.any(Number)));
  expect(data.library?.[0]).toMatchObject({ aiCheckedAt, track: { artist: "Dummy Official", title: "Dummy Song", tags: ["jazz"] } });
  expect(data.library?.[0].aiNameLookup).toBeUndefined();
  expect(data.aiStatus?.error).toBeUndefined();
  expect(itunesRequest).toHaveBeenCalledTimes(3);
  expect(tagRequest).toHaveBeenCalledOnce();
  expect(data.aiRequestTimes).toHaveLength(1);
});

it("blocks outbound AI calls at the persisted hourly limit", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const history = Array(60).fill(Date.now());
  const { data } = await startBackground({ settings: aiHttpSettings, library: [eligibleEntry], aiRequestTimes: history });
  await vi.waitFor(() => expect(data.aiStatus?.error).toBe("errAiHourlyLimit"));
  expect(request).not.toHaveBeenCalled();
  expect(data.library?.[0].aiCheckedAt).toBeUndefined();
});

it("keeps existing tags and puts validated AI tags within the existing shared-track limit", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(aiCompletion('{"tracks":[{"i":0,"tags":["j-pop"]}]}'));
  vi.stubGlobal("fetch", request);
  const tags = Array.from({ length: 24 }, (_, i) => `dummy-tag-${i}`);
  const { data } = await startBackground({ settings: aiHttpSettings,
    library: [{ ...eligibleEntry, shared: true, track: { ...youtubeTrack, tags } }] });
  await vi.waitFor(() => expect(data.library?.[0].aiCheckedAt).toEqual(expect.any(Number)));
  const track = data.library![0].track;
  expect(track.tags).toHaveLength(25);
  expect(track.tags).toEqual(expect.arrayContaining(tags));
  expect(toWireTrack(track).tags).toContain("j-pop");
});

it("lets removals finish during keyless enrichment and drops results for removed tracks", async () => {
  const { dashboard, data } = await startBackground({ library: [libraryEntry] });
  const response = deferred<Track>();
  vi.mocked(enrichKeyless).mockReturnValueOnce(response.promise);
  const enrich = dashboard({ type: "enrich", trackId: youtubeTrack.id });
  await vi.waitFor(() => expect(enrichKeyless).toHaveBeenCalledOnce());
  expect(await dashboard({ type: "library-remove", trackId: youtubeTrack.id })).toEqual({ ok: true });
  response.resolve({ ...youtubeTrack, tags: [...youtubeTrack.tags, "pop"] });
  expect(await enrich).toEqual({ ok: true });
  expect(data.library).toEqual([]);
});

it("merges keyless enrichment into the latest library entry without reverting concurrent edits", async () => {
  const { dashboard, data } = await startBackground({ library: [libraryEntry] });
  const response = deferred<Track>();
  vi.mocked(enrichKeyless).mockReturnValueOnce(response.promise);
  const enrich = dashboard({ type: "enrich", trackId: youtubeTrack.id });
  await vi.waitFor(() => expect(enrichKeyless).toHaveBeenCalledOnce());
  expect(await dashboard({
    type: "library-update", trackId: youtubeTrack.id, patch: { liked: true, tags: ["jazz"], addedTags: ["jazz"] },
  })).toEqual({ ok: true });
  response.resolve({ ...youtubeTrack, tags: ["rock", "pop"], durationSec: 123 });
  expect(await enrich).toEqual({ ok: true });
  expect(data.library).toEqual([{
    ...libraryEntry, metadataPermission: "explicit", liked: true, metaCheckedAt: Date.now(), updatedAt: expect.any(Number), aliasKeys: ["yt:dummyVid001", "ta:artist|track"],
    listenerTags: ["jazz"],
    track: { ...youtubeTrack, tags: ["jazz", "pop"], durationSec: 123 },
  }]);
});

it("merges official titles across YouTube IDs and keeps the existing video, history, and queue references", async () => {
  const imported: Track = {
    ...youtubeTrack, id: "yt:abcdefghijk", youtubeId: "abcdefghijk",
    spotifyId: "0123456789012345678901", title: "Track alternate spelling", tags: ["jazz"],
  };
  const existing = { ...libraryEntry, listenerTags: ["rock"], disliked: true, plays: 2, skips: 3, lastPlayedAt: 15, source: "YouTube" };
  const importedEntry = {
    ...libraryEntry, track: imported, liked: true, shared: true, plays: 4, skips: 1, addedAt: 10, lastPlayedAt: 20, source: "Spotify",
  };
  const unrelated = { ...youtubeTrack, id: "yt:12345678901", youtubeId: "12345678901", title: "Unrelated" };
  const { dashboard, data } = await startBackground({
    library: [existing, importedEntry, { ...libraryEntry, track: unrelated }],
    player: { queue: [existing.track, unrelated, imported], queueIndex: 2, source: "library" },
  });
  vi.mocked(enrichKeyless).mockResolvedValueOnce({ ...imported, title: youtubeTrack.title, tags: ["jazz", "pop"] });
  expect(await dashboard({ type: "enrich", trackId: imported.id })).toEqual({ ok: true });
  expect(data.library).toEqual([
    {
      ...existing, metadataPermission: "explicit", liked: true, disliked: false, shared: true, plays: 6, skips: 4, lastPlayedAt: 20, updatedAt: expect.any(Number),
      aliasKeys: expect.arrayContaining([
        "yt:abcdefghijk", "sp:0123456789012345678901", "ta:artist|track alternate spelling", "yt:dummyVid001", "ta:artist|track",
      ]),
      metaCheckedAt: Date.now(), track: {
        ...youtubeTrack, spotifyId: imported.spotifyId, artwork: youtubeThumbnail(youtubeTrack.youtubeId!), tags: ["jazz", "pop", "rock"],
      },
    },
    { ...libraryEntry, track: unrelated },
  ]);
  const merged = data.library![0].track;
  expect(data.player).toEqual({ queue: [merged, unrelated, merged], queueIndex: 2, source: "library" });
});

it("retains both entries' original aliases when enrichment merges them", async () => {
  const imported = { ...youtubeTrack, id: "yt:dummyVid002", youtubeId: "dummyVid002", title: "Alternate Track" };
  const { dashboard, data } = await startBackground({ library: [
    { ...libraryEntry, aliasKeys: ["ext:dummy-existing-alias"] },
    { ...libraryEntry, track: imported, aliasKeys: ["ext:dummy-imported-alias"] },
  ] });
  vi.mocked(enrichKeyless).mockResolvedValueOnce({ ...imported, title: youtubeTrack.title });

  expect(await dashboard({ type: "enrich", trackId: imported.id })).toEqual({ ok: true, trackId: youtubeTrack.id });

  expect(data.library).toHaveLength(1);
  expect(data.library?.[0].aliasKeys).toEqual(expect.arrayContaining([
    "ext:dummy-existing-alias", "ext:dummy-imported-alias", "yt:dummyVid001", "yt:dummyVid002", "ta:artist|alternate track",
  ]));
});

it("caps retained aliases at 16 when enrichment merges entries", async () => {
  const imported = { ...youtubeTrack, id: "yt:dummyVid002", youtubeId: "dummyVid002", title: "Alternate Track" };
  const { dashboard, data } = await startBackground({ library: [
    { ...libraryEntry, aliasKeys: Array.from({ length: 10 }, (_, i) => `ext:dummy-existing-${i}`) },
    { ...libraryEntry, track: imported, aliasKeys: Array.from({ length: 10 }, (_, i) => `ext:dummy-imported-${i}`) },
  ] });
  vi.mocked(enrichKeyless).mockResolvedValueOnce({ ...imported, title: youtubeTrack.title });

  expect(await dashboard({ type: "enrich", trackId: imported.id })).toEqual({ ok: true, trackId: youtubeTrack.id });

  expect(data.library).toHaveLength(1);
  expect(data.library?.[0].aliasKeys).toHaveLength(16);
  expect(new Set(data.library?.[0].aliasKeys).size).toBe(16);
});

it("reuses a merged entry when its former YouTube URL is added again", async () => {
  const imported = { ...youtubeTrack, id: "yt:dummyVid002", youtubeId: "dummyVid002", title: "Alternate Track" };
  const { dashboard, data } = await startBackground({ library: [
    libraryEntry, { ...libraryEntry, track: imported, addedAt: 2 },
  ] });
  vi.mocked(enrichKeyless).mockResolvedValueOnce({ ...imported, title: youtubeTrack.title });
  expect(await dashboard({ type: "enrich", trackId: imported.id })).toEqual({ ok: true });
  vi.mocked(fetchYouTubeTrack).mockResolvedValueOnce(imported);

  expect(await dashboard({ type: "library-add", url: "https://www.youtube.com/watch?v=dummyVid002", tags: ["jazz"] }))
    .toEqual({ ok: false, libraryAddError: "duplicate", trackId: youtubeTrack.id });
  expect(data.library?.[0].track.tags).toContain("jazz");
  expect(data.library?.[0].listenerTags).toEqual(["jazz"]);

  expect(data.library).toEqual([expect.objectContaining({ track: expect.objectContaining({ id: youtubeTrack.id }) })]);
});

it("shares a Spotify refresh and does not restore authorization after disconnect", async () => {
  const { dashboard, data } = await startBackground({
    settings: { ...defaultSettings, spotifyClientId: "client" }, spotifyAuth: auth,
  });
  const response = deferred<SpotifyAuth>();
  vi.mocked(refreshSpotify).mockReturnValue(response.promise);
  const first = dashboard({ type: "spotify-import" });
  const second = dashboard({ type: "spotify-import" });
  await vi.waitFor(() => expect(refreshSpotify).toHaveBeenCalled());
  expect(await dashboard({ type: "spotify-disconnect" })).toEqual({ ok: true });
  response.resolve({ ...auth, expiresAt: Date.now() + 60_000 });
  expect((await first).ok).toBe(false);
  expect((await second).ok).toBe(false);
  expect(refreshSpotify).toHaveBeenCalledOnce();
  expect(importTopTracks).not.toHaveBeenCalled();
  expect(data.spotifyAuth).toBeUndefined();
});

const dummySpotifyClient = "0123456789abcdef0123456789abcdef";
const dummySpotifyCustom = "fedcba9876543210fedcba9876543210";

it("logs in with the built-in app from the popup and exposes safe account status", async () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", dummySpotifyClient);
  vi.mocked(connectSpotify).mockResolvedValue({ ...auth, displayName: "Dummy Listener" });
  const { popup, data } = await startBackground();
  expect(await popup({ type: "spotify-connect" })).toEqual({ ok: true });
  expect(connectSpotify).toHaveBeenCalledWith(dummySpotifyClient);
  expect(data.spotifyAuth?.clientId).toBe(dummySpotifyClient);
  const result = await popup({ type: "popup-state" });
  expect(result).toMatchObject({ spotify: { connected: true, displayName: "Dummy Listener", clientId: "" } });
  expect(JSON.stringify(result)).not.toContain("accessToken");
  expect(JSON.stringify(result)).not.toContain("refreshToken");
  expect(await popup({ type: "spotify-disconnect" })).toEqual({ ok: true });
  expect(data.spotifyAuth).toBeUndefined();
});

it("uses a saved custom Spotify app before the built-in app and clears auth when switching", async () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", dummySpotifyClient);
  vi.mocked(connectSpotify).mockResolvedValue({ ...auth });
  const { dashboard, popup, data } = await startBackground({ settings: { ...defaultSettings, spotifyClientId: dummySpotifyCustom } });
  expect(await dashboard({ type: "spotify-connect" })).toEqual({ ok: true });
  expect(connectSpotify).toHaveBeenCalledWith(dummySpotifyCustom);
  expect(data.spotifyAuth?.clientId).toBe(dummySpotifyCustom);
  expect(await popup({ type: "settings-update", settings: { spotifyClientId: "" } })).toEqual({ ok: true });
  expect(data.spotifyAuth).toBeUndefined();
  expect(await popup({ type: "spotify-connect" })).toEqual({ ok: true });
  expect(connectSpotify).toHaveBeenLastCalledWith(dummySpotifyClient);
});

it("discards authorization from a different app on startup", async () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", dummySpotifyClient);
  const { data, popup } = await startBackground({ spotifyAuth: { ...auth, clientId: dummySpotifyCustom } });
  expect(data.spotifyAuth).toBeUndefined();
  expect(await popup({ type: "popup-state" })).toMatchObject({ spotify: { connected: false } });
});

it("keeps Spotify login failure available when the popup is reopened and clears it on logout", async () => {
  vi.mocked(connectSpotify).mockRejectedValue(new Error(SPOTIFY_TRIAL_ERROR));
  const { popup, chrome } = await startBackground();
  expect(await popup({ type: "spotify-connect" })).toEqual({ ok: false, errorCode: "spotifyTheAppIsInSpotifyTrialModeAnd", error: SPOTIFY_TRIAL_ERROR });
  expect(chrome.storage.session.set).toHaveBeenCalledWith({ spotifyError: SPOTIFY_TRIAL_ERROR });
  expect(await popup({ type: "popup-state" })).toMatchObject({ spotify: { error: SPOTIFY_TRIAL_ERROR } });
  expect(await popup({ type: "spotify-disconnect" })).toEqual({ ok: true });
  expect(await popup({ type: "popup-state" })).toMatchObject({ spotify: { error: undefined } });
});

it("does not restore Spotify login completed after switching apps", async () => {
  vi.stubGlobal("__SPOTIFY_CLIENT_ID__", dummySpotifyClient);
  const response = deferred<SpotifyAuth>();
  vi.mocked(connectSpotify).mockReturnValue(response.promise);
  const { popup, data } = await startBackground();
  const login = popup({ type: "spotify-connect" });
  await vi.waitFor(() => expect(connectSpotify).toHaveBeenCalled());
  await popup({ type: "settings-update", settings: { spotifyClientId: dummySpotifyCustom } });
  response.resolve({ ...auth });
  expect((await login).ok).toBe(false);
  expect(data.spotifyAuth).toBeUndefined();
  expect(await popup({ type: "popup-state" })).toMatchObject({ spotify: { error: undefined } });
});

it("normalizes raw Spotify login failures before persisting or returning popup feedback", async () => {
  vi.mocked(connectSpotify).mockRejectedValue(new Error("dummy-secret-provider-body"));
  const { popup, chrome } = await startBackground();
  const result = await popup({ type: "spotify-connect" });
  expect(result).toEqual({ ok: false, errorCode: "spotifyCouldNotConnectToSpotifyTryAgainLater", error: "Spotify の接続を完了できませんでした。時間をおいて再度お試しください。" });
  expect(JSON.stringify(chrome.storage.session.set.mock.calls)).not.toContain("dummy-secret-provider-body");
  expect(await popup({ type: "popup-state" })).toMatchObject({ spotify: { error: "Spotify の接続を完了できませんでした。時間をおいて再度お試しください。" } });
});

it("reports URL library membership through existing track keys and refreshes it on navigation", async () => {
  const { chrome, overlayTab } = await startBackground({ library: [{ ...libraryEntry,
    track: { ...youtubeTrack, id: "sp:dummyCrossProvider", spotifyId: "dummyCrossProvider" } }] });
  const overlay = overlayTab(80, "https://www.youtube.com/watch?v=dummyVid001");
  await vi.waitFor(() => expect(overlay.latestState()?.addedToLibrary).toBe(true));
  expect(overlay.latestState()?.urlTrackId).toBe("yt:dummyVid001");
  expect(overlay.latestState()).not.toHaveProperty("addedTrack");
  chrome.tabs.onUpdated.emit(80, { url: "https://www.youtube.com/watch?v=dummyVid002" });
  await vi.waitFor(() => expect(overlay.latestState()?.addedToLibrary).toBe(false));
  expect(overlay.latestState()?.urlTrackId).toBe("yt:dummyVid002");
  expect(chrome.tabs.get).not.toHaveBeenCalled();
});

it("echoes overlay add request ids on success and failure", async () => {
  const { overlayTab } = await startBackground();
  const overlay = overlayTab(80, "https://www.youtube.com/watch?v=dummyVid001");
  vi.mocked(fetchYouTubeTrack).mockResolvedValueOnce(youtubeTrack);
  expect(await overlay.add({ type: "add-current", requestId: 41 })).toEqual({ type: "overlay-result", ok: true, requestId: 41 });
  expect(await overlay.add({ type: "add-page", requestId: 42 })).toMatchObject({ type: "overlay-result", ok: false, requestId: 42 });
});

it("reports existing library entries on overlay add responses", async () => {
  const { data, overlayTab } = await startBackground({ library: [{ ...libraryEntry, track: youtubeTrack }] });
  const overlay = overlayTab(80, "https://www.youtube.com/watch?v=dummyVid001");
  vi.mocked(fetchYouTubeTrack).mockResolvedValueOnce(youtubeTrack);
  expect(await overlay.add({ type: "add-current", requestId: 43 })).toEqual({ type: "overlay-result", ok: true, requestId: 43, alreadyAdded: true });
  expect(data.library).toHaveLength(1);
});

it("adds dashboard and overlay oEmbed results alongside writes made while fetching", async () => {
  const { chrome, dashboard, data } = await startBackground({ library: [libraryEntry] });
  const dashboardTrack = { ...youtubeTrack, id: "yt:abcdefghijk", youtubeId: "abcdefghijk", title: "New", tags: [] };
  const dashboardResponse = deferred<Track>();
  const overlayResponse = deferred<Track>();
  vi.mocked(fetchYouTubeTrack).mockReturnValueOnce(dashboardResponse.promise).mockReturnValueOnce(overlayResponse.promise);
  const add = dashboard({ type: "library-add", url: "https://www.youtube.com/watch?v=abcdefghijk" });
  await vi.waitFor(() => expect(fetchYouTubeTrack).toHaveBeenCalledTimes(1));
  const overlay = {
    name: "overlay", sender: { id: "test", frameId: 0, tab: { id: 1 } },
    onMessage: event<[OverlayInbound]>(), onDisconnect: event(), postMessage: vi.fn(),
  };
  chrome.runtime.onConnect.emit(overlay);
  overlay.onMessage.emit({ type: "add-current" });
  await vi.waitFor(() => expect(fetchYouTubeTrack).toHaveBeenCalledTimes(2));
  expect(await dashboard({ type: "library-update", trackId: youtubeTrack.id, patch: { liked: true } })).toEqual({ ok: true });
  dashboardResponse.resolve(dashboardTrack);
  overlayResponse.resolve(youtubeTrack);
  expect(await add).toEqual({ ok: true });
  await vi.waitFor(() => expect(overlay.postMessage).toHaveBeenCalledWith({ type: "overlay-result", ok: true, alreadyAdded: true }));
  expect(data.library?.map(({ track, liked }) => [track.id, liked])).toEqual([
    [youtubeTrack.id, true], [dashboardTrack.id, false],
  ]);
});

it.each([undefined, 1, 2, 3, 4, 999])("clears saved GLOBAL profiles from protocol %s at startup while preserving library and friends", async peersProtocol => {
  const friendState = emptyFriendState();
  const { data } = await startBackground({
    library: [libraryEntry], friendState, peersProtocol,
    peers: { "dummy-old-peer": { id: "dummy-old-peer", name: "dummy", nearby: true, lastSeen: Date.now(),
      profile: peersProtocol === 2 ? { vector: Array<number>(64).fill(0.125), position: [0, 0, 0] } : tasteProfile([]),
      tracks: [{ track: youtubeTrack, rating: 1 }] } },
    onlinePeerIds: ["dummy-old-peer"],
    recommendations: [{ track: youtubeTrack, score: 1, likedBy: 1, reasons: ["dummy"] }],
  });
  expect(data.peers).toEqual({});
  expect(data.peersProtocol).toBe(PROTOCOL_VERSION);
  expect(data.onlinePeerIds).toEqual([]);
  expect(data.recommendations).toEqual([]);
  expect(data.library).toEqual([libraryEntry]);
  expect(data.friendState).toEqual(friendState);
});

it("stamps newly received GLOBAL peers after migration and retains them at the next startup", async () => {
  const { chrome, data } = await startBackground({ peersProtocol: undefined });
  chrome.runtime.onMessage.emit({ target: "background", type: "peer-hello", id: "dummy-new-peer",
    profile: tasteProfile([libraryEntry]), rev: 1, count: 1 },
  { id: "test", url: chrome.runtime.getURL("offscreen.html") }, () => {});
  await vi.waitFor(() => expect(data.peers?.["dummy-new-peer"]).toBeDefined());
  const peer = structuredClone(data.peers?.["dummy-new-peer"]);
  expect(chrome.storage.local.set).toHaveBeenCalledWith(expect.objectContaining({
    peers: { "dummy-new-peer": peer }, peersProtocol: PROTOCOL_VERSION,
  }));
  vi.clearAllTimers();
  vi.resetModules();
  const restarted = await startBackground(data);
  expect(restarted.data.peers?.["dummy-new-peer"]).toMatchObject({ id: peer?.id, profile: peer?.profile });
  expect(restarted.chrome.storage.local.set.mock.calls.filter(([patch]) =>
    patch.peersProtocol !== undefined && Object.keys(patch.peers ?? {}).length === 0)).toHaveLength(0);
});

it("reuses a recurring alarm and prunes seven-day-old peers and their recommendations on its tick", async () => {
  const now = Date.now();
  const { chrome, data } = await startBackground({
    peersProtocol: PROTOCOL_VERSION,
    peers: {
      old: {
        id: "old", name: "Old", nearby: true, lastSeen: now - PEER_TTL_MS + 60 * 60_000,
        profile: tasteProfile([]), tracks: [{ track: youtubeTrack, rating: 1 }],
      },
      current: { id: "current", name: "Current", nearby: false, lastSeen: now, profile: tasteProfile([]), tracks: [] },
    },
    onlinePeerIds: ["old"],
  }, { "peer-expiry": 60, "metadata-enrichment": 1 });
  expect(chrome.alarms.get).toHaveBeenCalledWith("peer-expiry");
  expect(chrome.alarms.create).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(data.recommendations).toHaveLength(1);
  vi.setSystemTime(now + 60 * 60_000);
  chrome.alarms.onAlarm.emit({ name: "unrelated" });
  await Promise.resolve();
  expect(Object.keys(data.peers ?? {})).toEqual(["old", "current"]);
  chrome.alarms.onAlarm.emit({ name: "peer-expiry" });
  await vi.waitFor(() => expect(Object.keys(data.peers ?? {})).toEqual(["current"]));
  expect(data.onlinePeerIds).toEqual([]);
  expect(data.recommendations).toEqual([]);
});

it("creates the peer expiry and metadata alarms when the worker starts without them", async () => {
  const { chrome } = await startBackground();
  expect(chrome.alarms.create.mock.calls).toEqual([
    ["peer-expiry", { periodInMinutes: 60 }],
    ["metadata-enrichment", { periodInMinutes: 1 }],
  ]);
});

it("evicts the oldest peer and its online ID and recommendations when a 51st peer arrives", async () => {
  const now = Date.now();
  const peers = Object.fromEntries(Array.from({ length: MAX_STORED_PEERS }, (_, index) => {
    const id = `dummy-peer-${index.toString().padStart(3, "0")}`;
    return [id, { id, name: id, nearby: true, lastSeen: now - MAX_STORED_PEERS + index,
      profile: tasteProfile([]), tracks: index === 0 ? [{ track: youtubeTrack, rating: 1 }] : [] }];
  }));
  const { chrome, data } = await startBackground({ peersProtocol: PROTOCOL_VERSION, peers, onlinePeerIds: Object.keys(peers) });
  await vi.advanceTimersByTimeAsync(1000);
  expect(data.recommendations).toHaveLength(1);
  chrome.runtime.onMessage.emit({ target: "background", type: "peer-hello", id: "dummy-new-peer",
    profile: tasteProfile([]), rev: 1, count: 0 },
  { id: "test", url: chrome.runtime.getURL("offscreen.html") }, () => {});
  await vi.waitFor(() => expect(data.peers?.["dummy-new-peer"]).toBeDefined());
  expect(Object.keys(data.peers ?? {})).toHaveLength(MAX_STORED_PEERS);
  expect(data.peers).not.toHaveProperty("dummy-peer-000");
  expect(data.onlinePeerIds).not.toContain("dummy-peer-000");
  expect(data.onlinePeerIds).toContain("dummy-new-peer");
  expect(data.recommendations).toEqual([]);
});

it("prioritizes a library edit over both caches and evicts the GLOBAL state from memory", async () => {
  const peer = { id: "dummy-peer", name: "Dummy Listener", nearby: true, lastSeen: Date.now(),
    profile: tasteProfile([]), tracks: [{ track: youtubeTrack, rating: 1 }] };
  const recommendations = [{ track: youtubeTrack, score: 1, likedBy: 1, reasons: [peer.name] }];
  const { chrome, data, dashboard, popup } = await startBackground({
    library: [libraryEntry], peersProtocol: PROTOCOL_VERSION, peers: { [peer.id]: peer },
    onlinePeerIds: [peer.id], recommendations,
  });
  const stored = Object.assign(data, { lyricsCache: { dummy: {} } });
  const attempts: boolean[] = [];
  const set = chrome.storage.local.set;
  const persist = set.getMockImplementation()!;
  set.mockClear().mockImplementation(async patch => {
    if (patch.library) {
      attempts.push(Object.hasOwn(stored, "lyricsCache"));
      if (Object.hasOwn(stored, "lyricsCache") || patch.peers === undefined) throw new Error("QUOTA_BYTES quota exceeded");
    }
    await persist(patch);
  });
  expect(await popup({ type: "popup-state" })).toMatchObject({ state: { onlinePeers: 1, nearbyPeers: 1 } });
  expect(await dashboard({ type: "library-update", trackId: youtubeTrack.id, patch: { liked: true } })).toEqual({ ok: true });
  expect(attempts).toEqual([true, false, false]);
  const libraryWrites = set.mock.calls.map(([patch]) => patch).filter(patch => patch.library);
  expect(libraryWrites[1]).toEqual(libraryWrites[0]);
  expect(libraryWrites[2]).toEqual({ ...libraryWrites[0], peers: {}, peersProtocol: PROTOCOL_VERSION, recommendations: [], onlinePeerIds: [] });
  expect(stored).toMatchObject({ library: [{ liked: true }], peers: {}, recommendations: [], onlinePeerIds: [] });
  expect(stored).not.toHaveProperty("lyricsCache");
  expect(await popup({ type: "popup-state" })).toMatchObject({ state: { onlinePeers: 0, nearbyPeers: 0 } });
  const sender = { id: "test", url: chrome.runtime.getURL("offscreen.html") };
  const reply = await new Promise(resolve => chrome.runtime.onMessage.emit({ target: "background", type: "peer-hello",
    id: peer.id, profile: peer.profile, rev: 1, count: 1 }, sender, resolve));
  expect(reply).toEqual({ needsList: true });
  expect(stored.peers?.[peer.id]).toMatchObject({ nearby: false, tracks: [] });
});

it("reports a missing nonempty peer list and clears the request after receiving it", async () => {
  const { chrome } = await startBackground();
  const sender = { id: "test", url: chrome.runtime.getURL("offscreen.html") };
  const hello = () => new Promise(resolve => chrome.runtime.onMessage.emit({ target: "background", type: "peer-hello",
    id: "dummy-peer", profile: tasteProfile([]), rev: 1, count: 1 }, sender, resolve));
  expect(await hello()).toEqual({ needsList: true });
  chrome.runtime.onMessage.emit({ target: "background", type: "peer-list", id: "dummy-peer", rev: 1,
    tracks: [{ track: youtubeTrack, rating: 1 }] }, sender, () => {});
  expect(await hello()).toEqual({ needsList: false });
});

it("retries incomplete metadata without assigning a video ID and keeps queue references", async () => {
  const track: Track = { id: "ext:example", title: "Track", artist: "Artist", tags: [] };
  const partial = { ...track, tags: ["pop"] };
  vi.mocked(enrichKeyless).mockRejectedValueOnce(new MetadataError("MusicBrainz", 503, partial));
  const { chrome, data } = await startBackground({
    library: [{ ...eligibleEntry, track, metaCheckedAt: undefined }],
    player: { queue: [track], queueIndex: 0, source: "library" },
  });
  await vi.waitFor(() => expect(data.library?.[0].track).toEqual(partial));
  expect(data.library?.[0].metaCheckedAt).toBeUndefined();
  expect(data.player?.queue[0]).toEqual(data.library?.[0].track);
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.waitFor(() => expect(data.library?.[0].metaCheckedAt).toEqual(expect.any(Number)));
  expect(data.library?.[0].track.youtubeId).toBeUndefined();
  expect(enrichKeyless).toHaveBeenCalledTimes(2);
});

it("does not retry an old YouTube lookup for a track with completed metadata", async () => {
  const track: Track = { id: "ext:legacy", title: "Track", artist: "Artist", tags: [] };
  const fetchImpl = vi.fn();
  vi.stubGlobal("fetch", fetchImpl);
  const { chrome, data } = await startBackground({
    library: [{ ...eligibleEntry, track, metaCheckedAt: 1, youtubeLookup: { failures: 1, retryAt: 1 } }],
  });
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.advanceTimersByTimeAsync(0);
  expect(data.library?.[0].track).toEqual(track);
  expect(enrichKeyless).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("reports a failed dashboard URL lookup without saving a track", async () => {
  const { dashboard, data } = await startBackground();
  vi.mocked(fetchYouTubeTrack).mockRejectedValueOnce(new TypeError("network failure"));

  expect(await dashboard({ type: "library-add", url: "https://youtu.be/dummyVid001" }))
    .toEqual({ ok: false, libraryAddError: "youtubeLookup" });
  expect(data.library ?? []).toEqual([]);
});

it("notifies the dashboard when enrichment fails after saving a URL", async () => {
  const { chrome, dashboard, data } = await startBackground();
  vi.mocked(fetchYouTubeTrack).mockResolvedValueOnce(youtubeTrack);
  vi.mocked(enrichKeyless).mockRejectedValueOnce(new MetadataError("MusicBrainz", 503));

  expect(await dashboard({ type: "library-add", url: "https://youtu.be/dummyVid001", submissionId: "submission" }))
    .toEqual({ ok: true });
  await vi.waitFor(() => expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
    type: "library-add-details-failed", submissionId: "submission",
  }));
  expect(data.library?.[0].track.id).toBe(youtubeTrack.id);
});

it("adds a Spotify URL through the Web API when connected", async () => {
  const spotifyId = "0123456789012345678901";
  const fetch = vi.fn(async () => Response.json({
    id: spotifyId, name: "Track", artists: [{ name: "Artist" }], duration_ms: 180_000,
  }));
  vi.stubGlobal("fetch", fetch);
  const { dashboard, data } = await startBackground({
    settings: { ...defaultSettings, spotifyClientId: "client" },
    spotifyAuth: { ...auth, expiresAt: Date.now() + 60_000 },
  });
  expect(await dashboard({
    type: "library-add", url: `https://open.spotify.com/intl-ja/track/${spotifyId}`, tags: ["ポップ"],
  })).toEqual({ ok: true });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(`https://api.spotify.com/v1/tracks/${spotifyId}`, expect.objectContaining({
    headers: { Authorization: "Bearer access" },
  }));
  await vi.waitFor(() => expect(data.library?.[0].metaCheckedAt).toEqual(expect.any(Number)));
  expect(data.library?.[0].track).toMatchObject({
    id: `sp:${spotifyId}`, spotifyId, title: "Track", artist: "Artist", durationSec: 180, tags: ["pop"],
  });
  expect(data.library?.[0].listenerTags).toEqual(["pop"]);
});

it("does not fetch or save a pasted Spotify link while disconnected", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { dashboard, data } = await startBackground();
  expect(await dashboard({ type: "library-add", url: `https://open.spotify.com/track/${dummySpotifyTrackId}` }))
    .toEqual({ ok: false, libraryAddError: "spotifyLookup" });
  expect(fetch).not.toHaveBeenCalled();
  expect(data.library ?? []).toEqual([]);
});

it("rejects now-playing messages from other extensions, unrelated hosts and with blank metadata", async () => {
  const { data, listen } = await startBackground();
  expect(await listen({}, "https://open.spotify.com.example.com/")).toEqual({ accepted: false });
  expect(await listen({}, "http://open.spotify.com/")).toEqual({ accepted: false });
  expect(await listen({}, "https://open.spotify.com/", "other")).toEqual({ accepted: false });
  expect(await listen({ title: "  " })).toEqual({ accepted: false });
  expect(await listen({ artist: "  " })).toEqual({ accepted: false });
  expect(await listen({ eventId: undefined })).toEqual({ accepted: false });
  expect(await listen({ eventId: "invalid" })).toEqual({ accepted: false });
  expect(data.library ?? []).toEqual([]);
});

const dummySpotifyTrackId = "DummySpotifyTrackId001";
const spotifyPageTrack = { title: "Page Track", artist: "Page Artist", spotifyId: dummySpotifyTrackId, playing: true };

it("adds a provider page snapshot only from the matching tab and document", async () => {
  const { chrome, data, dashboard, playlistPicker, pageState } = await startBackground();
  const url = "https://open.spotify.com/";
  const sender = { id: chrome.runtime.id, url, tab: { id: 95, url } as chrome.tabs.Tab, frameId: 0, documentId: "dummy-document" };
  await pageState(spotifyPageTrack, 95, url, { documentId: sender.documentId });
  await dashboard({ type: "playlist-create", name: "ページ曲" });
  const [id] = Object.keys(data.playlists!.items);
  const trackId = `sp:${dummySpotifyTrackId}`;
  const add = { type: "playlist-add-page", id, trackId } as const;
  expect(await playlistPicker(add, { ...sender, documentId: "dummy-other-document" })).toMatchObject({ ok: false });
  expect(await playlistPicker(add, sender)).toMatchObject({ ok: true, id });
  expect(await playlistPicker({ type: "playlist-list", page: true, trackId }, sender)).toEqual({
    ok: true, playlists: [{ id, name: "ページ曲", containsTrack: true }],
  });
  expect(data.playlists!.items[id].tracks).toMatchObject([{ id: trackId, title: spotifyPageTrack.title, artist: spotifyPageTrack.artist }]);
  expect(data.library ?? []).toEqual([]);
  await pageState({ cleared: true }, 95, url, { documentId: sender.documentId });
  expect(await playlistPicker(add, sender)).toMatchObject({ ok: false, error: expect.stringContaining("変わりました") });
});

it("adds a YouTube page track before playback and rejects a stale page selection", async () => {
  const { chrome, data, playlistPicker } = await startBackground();
  const url = "https://www.youtube.com/watch?v=dummyVid001";
  const sender = { id: chrome.runtime.id, url, tab: { id: 95, url } as chrome.tabs.Tab, frameId: 0 };
  vi.mocked(fetchYouTubeTrack).mockResolvedValue(youtubeTrack);
  const create = { type: "playlist-create-page", name: "ページ曲", trackId: youtubeTrack.id } as const;
  expect(await playlistPicker(create, sender)).toMatchObject({ ok: true });
  expect(fetchYouTubeTrack).toHaveBeenCalledWith(youtubeTrack.youtubeId);
  const [playlist] = Object.values(data.playlists!.items);
  expect(playlist.tracks).toMatchObject([youtubeTrack]);
  chrome.tabs.get.mockResolvedValue({ url: "https://www.youtube.com/watch?v=dummyVid002" });
  expect(await playlistPicker(create, sender)).toMatchObject({ ok: false });
  expect(fetchYouTubeTrack).toHaveBeenCalledTimes(1);
});

it("uses the provider ID for page snapshots of legacy library tracks", async () => {
  const { artist, title, spotifyId } = spotifyPageTrack;
  const legacyId = externalTrackId(artist, title);
  const track = { id: legacyId, title, artist, spotifyId, tags: [] };
  const { chrome, data, playlistPicker } = await startBackground({
    library: [{ ...libraryEntry, track, youtubeLookup: "not-found" }],
  });
  const url = `https://open.spotify.com/track/${spotifyId}`;
  chrome.tabs.get.mockResolvedValue({ url });
  const sender = { id: chrome.runtime.id, url, tab: { id: 95, url } as chrome.tabs.Tab, frameId: 0 };
  const trackId = `sp:${spotifyId}`;
  expect(await playlistPicker({ type: "playlist-create-page", name: "ページ曲", trackId }, sender)).toMatchObject({ ok: true });
  expect(Object.values(data.playlists!.items)[0].tracks).toEqual([{ ...track, id: trackId }]);
  expect(data.library?.[0].track.id).toBe(legacyId);
});

it("broadcasts the representative page, prefers the receiving tab's own page, and clears on disappearance, close and navigation", async () => {
  const { chrome, overlayTab, pageState } = await startBackground();
  const spotify = overlayTab(95, "https://open.spotify.com/", "spotify-doc");
  const appleUrl = "https://music.apple.com/jp/";
  const apple = overlayTab(96, appleUrl, "apple-doc");
  const other = overlayTab(97, "https://example.com/", "example-doc");
  const spotifyState = (message: Parameters<typeof pageState>[0]) => pageState(message, 95, "https://open.spotify.com/", { documentId: "spotify-doc" });
  const appleState = (message: Parameters<typeof pageState>[0]) => pageState(message, 96, appleUrl, { documentId: "apple-doc" });
  await vi.waitFor(() => expect(apple.latestState()).toBeDefined());

  expect(await spotifyState({ ...spotifyPageTrack, artwork: "https://untrusted.example/art.jpg" })).toEqual({ accepted: true });
  expect(spotify.latestState()?.page).toMatchObject({
    trackId: `sp:${dummySpotifyTrackId}`, site: "Spotify", title: "Page Track", artist: "Page Artist", playing: true, inLibrary: false, liked: false,
    pageTarget: expect.any(String),
  });
  expect(spotify.latestState()?.page?.artwork).toBeUndefined();
  expect(apple.latestState()?.page).toMatchObject({ title: "Page Track", remote: true });
  expect(other.latestState()?.page).toMatchObject({ title: "Page Track", remote: true });
  expect(await appleState({ ...spotifyPageTrack, title: "Apple Track", playing: false })).toEqual({ accepted: true });
  expect(apple.latestState()?.page).toMatchObject({ site: "Apple Music", title: "Apple Track", playing: false });
  expect(apple.latestState()?.page?.remote).toBeUndefined();
  expect(spotify.latestState()?.page?.title).toBe("Page Track");

  chrome.tabs.onUpdated.emit(95, { url: "https://open.spotify.com/search" });
  await appleState({ ...spotifyPageTrack, title: "Apple Track", playing: false });
  expect(spotify.latestState()?.page?.title).toBe("Page Track");

  expect(await spotifyState({ cleared: true })).toEqual({ accepted: true });
  expect(spotify.latestState()?.page).toBeUndefined();
  expect(other.latestState()?.page).toBeUndefined();
  await spotifyState(spotifyPageTrack);
  chrome.tabs.onRemoved.emit(95);
  await vi.waitFor(async () => {
    const { pagePlaybackByTab } = await chrome.storage.session.get();
    expect(pagePlaybackByTab).not.toHaveProperty("95");
  });
  expect(other.latestState()?.page).toBeUndefined();
  chrome.tabs.onUpdated.emit(96, { url: "https://example.invalid/" });
  await vi.waitFor(() => expect(apple.latestState()?.page).toBeUndefined());
  expect(await chrome.storage.session.get()).toMatchObject({ pagePlaybackByTab: {} });
});

it("restores the page snapshot for the same document after a worker restart and discards it on document replacement", async () => {
  const session = {};
  const first = await startBackground({}, {}, session);
  await first.pageState(spotifyPageTrack, 95, "https://open.spotify.com/", { documentId: "music-document" });
  vi.clearAllTimers();
  vi.resetModules();
  const restarted = await startBackground(first.data, {}, session);
  const same = restarted.overlayTab(95, "https://open.spotify.com/", "music-document");
  const remote = restarted.overlayTab(96, "https://example.com/", "remote-document");
  await vi.waitFor(() => expect(same.latestState()?.page).toMatchObject({ site: "Spotify", title: "Page Track" }));
  expect(remote.latestState()?.page).toMatchObject({ remote: true, title: "Page Track" });
  const different = restarted.overlayTab(95, "https://open.spotify.com/", "different-document");
  await vi.waitFor(() => expect(different.latestState()).toBeDefined());
  expect(different.latestState()?.page).toBeUndefined();
  expect(remote.latestState()?.page).toBeUndefined();
  expect(await restarted.pageState({ cleared: true }, 95, "https://open.spotify.com/", { documentId: "different-document" })).toEqual({ accepted: true });
  expect(await restarted.chrome.storage.session.get()).toMatchObject({ pagePlaybackByTab: {} });
  expect(await restarted.pageState(spotifyPageTrack, 95, "https://open.spotify.com/", { documentId: "music-document" })).toEqual({ accepted: false });
});

const mediaSample = { available: true as const, playing: true, position: 20, duration: 120, seekable: true, rate: 1 };
const watchUrl = "https://www.youtube.com/watch?v=dummyVid001";
const nextWatchUrl = "https://www.youtube.com/watch?v=dummyVid002";
const observedVideo = { title: "Video", artist: "Channel", playing: true };

it("notifies watching popups of page changes and prefers the popup tab without requiring a receiver overlay", async () => {
  const { chrome, overlayTab, pageState, popup } = await startBackground();
  const watcher = {
    name: "popup", sender: { id: "test", url: chrome.runtime.getURL("popup.html") },
    onMessage: event<[{ type: string; tabId: number }]>(), onDisconnect: event(), postMessage: vi.fn(),
  };
  chrome.runtime.onConnect.emit(watcher);
  watcher.onMessage.emit({ type: "popup-watch", tabId: 97 });
  const read = (tabId = 97) => popup({ type: "popup-state", tabId });
  const changed = () => {
    expect(watcher.postMessage).toHaveBeenCalledWith({ type: "popup-state-changed" });
    watcher.postMessage.mockClear();
  };
  const a = overlayTab(95, watchUrl, "doc-a");
  const b = overlayTab(96, nextWatchUrl, "doc-b");
  await read();
  watcher.postMessage.mockClear();
  await pageState(observedVideo, 95, watchUrl, { documentId: "doc-a" });
  changed();
  const aTarget = a.latestState()!.page!.pageTarget!;
  expect(await read()).toMatchObject({ ok: true, page: { remote: true, title: "Video", artist: "Channel", pageTarget: aTarget, playing: true } });
  expect(await read(95)).toMatchObject({ page: { pageTarget: aTarget } });
  expect(await read(95)).not.toHaveProperty("page.remote");
  expect(await read(95)).not.toHaveProperty("page.artwork");
  expect(await read(95)).not.toHaveProperty("page.youtubePageKey");
  const thumbnail = "data:image/jpeg;base64,AA==";
  a.onMessage.emit({ type: "page-artwork", pageTarget: aTarget, thumbnail });
  expect(await read()).toMatchObject({ page: { thumbnail } });
  changed();
  expect(await read(95)).toMatchObject({ page: { thumbnail } });

  await pageState({ ...observedVideo, title: "Latest" }, 96, nextWatchUrl, { documentId: "doc-b" });
  changed();
  const bTarget = b.latestState()!.page!.pageTarget!;
  expect(await read()).toMatchObject({ page: { pageTarget: bTarget, title: "Latest", remote: true } });
  expect(await read(95)).toMatchObject({ page: { pageTarget: aTarget } });
  b.onMessage.emit({ type: "page-media", pageTarget: bTarget, media: { ...mediaSample, playing: false } });
  expect(await read()).toMatchObject({ page: { pageTarget: aTarget, playing: true } });
  changed();
  expect(await read(96)).toMatchObject({ page: { pageTarget: bTarget, playing: false } });
  a.onMessage.emit({ type: "page-media", pageTarget: aTarget, media: { ...mediaSample, playing: false } });
  expect(await read()).toMatchObject({ page: { pageTarget: aTarget, playing: false } });
  changed();
  await pageState({ ...observedVideo, title: "New song" }, 95, watchUrl, { documentId: "doc-a" });
  changed();
  expect(await read()).toMatchObject({ page: { title: "New song", playing: true } });
  expect(await read()).not.toMatchObject({ page: { pageTarget: aTarget } });
  await pageState({ cleared: true }, 95, watchUrl, { documentId: "doc-a" });
  changed();
  expect(await read()).toMatchObject({ page: { pageTarget: bTarget, playing: false } });
  b.onDisconnect.emit();
  expect(await read()).not.toHaveProperty("page");
  changed();
  // A persisted snapshot is eligible again only while its original source document is connected.
  overlayTab(96, nextWatchUrl, "doc-b");
  expect(await read()).toMatchObject({ page: { pageTarget: bTarget } });
  changed();
  chrome.tabs.onRemoved.emit(96);
  expect(await read()).not.toHaveProperty("page");
  changed();
});

it("relays popup page actions through the shared document validation for both own and other tabs", async () => {
  const { chrome, data, dashboard, popup, playlistPicker, overlayTab, pageState } = await startBackground();
  const source = overlayTab(95, watchUrl, "source-document");
  chrome.tabs.get.mockResolvedValue({ url: watchUrl, windowId: 4 });
  await pageState(observedVideo, 95, watchUrl, { documentId: "source-document" });
  const { pageTarget, trackId } = source.latestState()!.page!;
  const own = { tabId: 95, pageTarget: pageTarget! };
  const other = { tabId: 97, pageTarget: pageTarget! };
  chrome.tabs.sendMessage.mockResolvedValue({ ok: true, media: { ...mediaSample, playing: false } });
  expect(await popup({ type: "popup-page-command", ...own, cmd: "pause" })).toEqual({ ok: true });
  expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(95,
    { type: "page-media-command", pageTarget, cmd: "pause", value: undefined }, { frameId: 0, documentId: "source-document" });
  expect(await popup({ type: "popup-state", tabId: 97 })).toMatchObject({ page: { playing: false, remote: true } });
  chrome.tabs.sendMessage.mockResolvedValue({ ok: true, media: mediaSample });
  expect(await popup({ type: "popup-page-command", ...other, cmd: "play" })).toEqual({ ok: true });
  expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(95,
    { type: "page-media-command", pageTarget, cmd: "play", value: undefined }, { frameId: 0, documentId: "source-document" });
  expect(await popup({ type: "popup-page-command", ...other, cmd: "focus" })).toEqual({ ok: true });
  expect(chrome.tabs.update).toHaveBeenCalledWith(95, { active: true });
  expect(chrome.windows.update).toHaveBeenCalledWith(4, { focused: true });
  expect(await popup({ type: "popup-add-page", ...own })).toEqual({ ok: true });
  expect(await popup({ type: "popup-add-page", ...other, liked: true })).toEqual({ ok: true });
  expect(await popup({ type: "popup-state", tabId: 97 })).toMatchObject({ page: { inLibrary: true, liked: true } });
  expect(data.library).toMatchObject([{ track: { id: trackId, title: "Video" }, liked: true, plays: 0 }]);
  expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(95,
    { type: "page-media-command", pageTarget, cmd: "validate", value: undefined }, { frameId: 0, documentId: "source-document" });
  const sender = { id: "test", url: chrome.runtime.getURL("popup.html") };
  const target = { ...other, trackId: trackId! };
  await dashboard({ type: "playlist-create", name: "Songs" });
  const [id] = Object.keys(data.playlists!.items);
  expect(await playlistPicker({ type: "playlist-list", page: true, ...target }, sender)).toMatchObject({ ok: true, playlists: [{ id, containsTrack: false }] });
  expect(await playlistPicker({ type: "playlist-add-page", id, ...target }, sender)).toMatchObject({ ok: true, id });
  expect(data.playlists!.items[id].tracks).toMatchObject([{ id: trackId }]);
  expect(await playlistPicker({ type: "playlist-create-page", name: "New", ...target }, sender)).toMatchObject({ ok: true });
  expect(await playlistPicker({ type: "playlist-create-page", name: "Missing token", trackId: trackId! }, sender)).toMatchObject({ ok: false });

  // A live source must validate the same song even for the popup's own tab.
  chrome.tabs.sendMessage.mockResolvedValue({ ok: false });
  expect(await popup({ type: "popup-add-page", ...own, liked: false })).toMatchObject({ ok: false });
  expect(await popup({ type: "popup-page-command", ...own, cmd: "pause" })).toMatchObject({ ok: false });
  expect(await playlistPicker({ type: "playlist-create-page", name: "Stale", ...target }, sender)).toMatchObject({ ok: false });
  expect(data.library?.[0].liked).toBe(true);
  chrome.tabs.sendMessage.mockResolvedValue({ ok: true, media: mediaSample });
  // The token cannot be reused once another snapshot takes its place.
  await pageState({ ...observedVideo, title: "New song" }, 95, watchUrl, { documentId: "source-document" });
  const newTarget = source.latestState()!.page!.pageTarget!;
  chrome.tabs.sendMessage.mockClear();
  expect(await popup({ type: "popup-page-command", ...other, cmd: "pause" })).toMatchObject({ ok: false });
  expect(await popup({ type: "popup-add-page", ...own })).toMatchObject({ ok: false });
  expect(await playlistPicker({ type: "playlist-add-page", id, ...target }, sender)).toMatchObject({ ok: false });
  expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  await dashboard({ type: "consent-update", global: "share", autoImport: false, allSites: false });
  expect(await popup({ type: "popup-state", tabId: 95 })).not.toHaveProperty("page");
  expect(await popup({ type: "popup-page-command", tabId: 95, pageTarget: newTarget, cmd: "play" })).toMatchObject({ ok: false });
});

it("chooses the latest playing page, ignores periodic samples for priority, and retains the most recently paused song", async () => {
  const { overlayTab, pageState, popup } = await startBackground();
  const a = overlayTab(95, watchUrl, "doc-a");
  const b = overlayTab(96, nextWatchUrl, "doc-b");
  const receiver = overlayTab(97, "https://example.com", "doc-c");
  await pageState(observedVideo, 95, watchUrl, { documentId: "doc-a" });
  const aTarget = a.latestState()!.page!.pageTarget!;
  expect(receiver.latestState()?.page).toMatchObject({ remote: true, title: "Video", pageTarget: aTarget });
  // Same title and artist, but a different document and actual video.
  await pageState(observedVideo, 96, nextWatchUrl, { documentId: "doc-b" });
  const bTarget = b.latestState()!.page!.pageTarget!;
  expect(bTarget).not.toBe(aTarget);
  expect(b.latestState()?.page?.artwork).toBe(youtubeThumbnail("dummyVid002"));
  expect(receiver.latestState()?.page).toMatchObject({ pageTarget: bTarget });
  expect(receiver.latestState()?.page?.artwork).toBeUndefined();
  // Provider URLs are not rendered on unrelated websites. Only the source's
  // bounded local JPEG is delivered to the receiver.
  const thumbnail = "data:image/jpeg;base64,AA==";
  b.onMessage.emit({ type: "page-artwork", pageTarget: bTarget, thumbnail: youtubeThumbnail("dummyVid002") });
  receiver.onMessage.emit({ type: "page-artwork", pageTarget: bTarget, thumbnail });
  await popup({ type: "popup-state" });
  expect(receiver.latestState()?.page?.thumbnail).toBeUndefined();
  b.onMessage.emit({ type: "page-artwork", pageTarget: bTarget, thumbnail });
  await popup({ type: "popup-state" });
  expect(receiver.latestState()?.page?.thumbnail).toBe(thumbnail);
  a.onMessage.emit({ type: "page-media", pageTarget: aTarget, media: mediaSample });
  await popup({ type: "popup-state" });
  expect(receiver.latestState()?.page?.pageTarget).toBe(bTarget);
  expect(a.latestState()?.page).toMatchObject({ pageTarget: aTarget, media: { position: 20 } });
  b.onMessage.emit({ type: "page-media", pageTarget: bTarget, media: { ...mediaSample, playing: false } });
  await popup({ type: "popup-state" });
  expect(receiver.latestState()?.page).toMatchObject({ pageTarget: aTarget, playing: true });
  a.onMessage.emit({ type: "page-media", pageTarget: aTarget, media: { ...mediaSample, playing: false, position: 35 } });
  await popup({ type: "popup-state" });
  expect(receiver.latestState()?.page).toMatchObject({ pageTarget: aTarget, playing: false, media: { position: 35, playing: false } });
  b.onMessage.emit({ type: "page-media", pageTarget: bTarget, media: mediaSample });
  await popup({ type: "popup-state" });
  expect(receiver.latestState()?.page).toMatchObject({ pageTarget: bTarget, playing: true });
  // A receiver cannot impersonate the source of a progress sample.
  receiver.onMessage.emit({ type: "page-media", pageTarget: bTarget, media: { ...mediaSample, position: 99 } });
  await popup({ type: "popup-state" });
  expect(receiver.latestState()?.page?.media).toMatchObject({ position: 20 });
});

it("invalidates remote YouTube Music playback on a video URL change and stops page handling when consent is revoked", async () => {
  const { chrome, data, overlayTab, pageState, popup, dashboard } = await startBackground();
  const musicUrl = "https://music.youtube.com/watch?v=dummyVid001";
  const nextUrl = "https://music.youtube.com/watch?v=dummyVid002";
  const source = overlayTab(95, musicUrl, "source-document");
  const receiver = overlayTab(97, "https://example.com/", "receiver-document");
  await vi.advanceTimersByTimeAsync(1000);
  await popup({ type: "popup-state" });
  const before = structuredClone(data);
  chrome.runtime.sendMessage.mockClear();
  chrome.storage.local.set.mockClear();
  await pageState(observedVideo, 95, musicUrl, { documentId: "source-document" });
  const oldTarget = source.latestState()!.page!.pageTarget!;
  source.onMessage.emit({ type: "page-media", pageTarget: oldTarget, media: mediaSample });
  await popup({ type: "popup-state" });
  expect(receiver.latestState()?.page).toMatchObject({ remote: true, site: "YouTube Music", pageTarget: oldTarget, media: { position: 20 } });
  expect(data).toEqual(before);
  expect(chrome.storage.local.set).not.toHaveBeenCalled();
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "publish" }));
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "friend-publish" }));
  chrome.tabs.onUpdated.emit(95, { url: nextUrl });
  await popup({ type: "popup-state" });
  expect(receiver.latestState()?.page).toBeUndefined();
  await pageState(observedVideo, 95, nextUrl, { documentId: "source-document" });
  expect(receiver.latestState()?.page?.pageTarget).not.toBe(oldTarget);
  const currentTarget = source.latestState()!.page!.pageTarget!;
  expect(await dashboard({ type: "consent-update", global: "share", autoImport: false, allSites: false })).toEqual({ ok: true });
  await vi.waitFor(() => expect(receiver.latestState()?.page).toBeUndefined());
  source.onMessage.emit({ type: "page-media", pageTarget: currentTarget, media: mediaSample });
  await popup({ type: "popup-state" });
  expect(await chrome.storage.session.get()).not.toHaveProperty("pagePlaybackByTab");
  expect(await receiver.add({ type: "add-page", pageTarget: currentTarget })).toMatchObject({ ok: false });
});

it("relays explicit play, pause, seek and focus to the source document and validates remote manual additions", async () => {
  const { chrome, data, overlayTab, pageState, popup, playlistPicker, dashboard } = await startBackground();
  const source = overlayTab(95, watchUrl, "source-document");
  const receiver = overlayTab(97, "https://example.com/", "receiver-document");
  const sender = { id: chrome.runtime.id, frameId: 0, documentId: "receiver-document", tab: { id: 97, url: "https://example.com/" } as chrome.tabs.Tab };
  chrome.tabs.get.mockResolvedValue({ url: watchUrl, windowId: 4 });
  await pageState(observedVideo, 95, watchUrl, { documentId: "source-document" });
  const { pageTarget, trackId } = receiver.latestState()!.page!;
  expect(pageTarget).toBeTruthy();
  source.onMessage.emit({ type: "page-media", pageTarget: pageTarget!, media: mediaSample });
  await popup({ type: "popup-state" });
  expect(receiver.latestState()?.page?.media).toMatchObject({ ...mediaSample, sampledAt: expect.any(Number) });
  const command = async (cmd: "pause" | "play" | "seek" | "focus", value?: number) => {
    receiver.postMessage.mockClear();
    receiver.onMessage.emit({ type: "page-command", pageTarget: pageTarget!, cmd, value });
    await vi.waitFor(() => expect(receiver.postMessage).toHaveBeenCalledWith({ type: "page-command-result", ok: true }));
    expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(95,
      { type: "page-media-command", pageTarget, cmd: cmd === "focus" ? "validate" : cmd, value },
      { frameId: 0, documentId: "source-document" });
  };
  chrome.tabs.sendMessage.mockResolvedValue({ ok: true, media: { ...mediaSample, playing: false } });
  await command("pause");
  expect(receiver.latestState()?.page?.playing).toBe(false);
  chrome.tabs.sendMessage.mockResolvedValue({ ok: true, media: mediaSample });
  await command("play");
  expect(receiver.latestState()?.page?.playing).toBe(true);
  chrome.tabs.sendMessage.mockResolvedValue({ ok: true, media: { ...mediaSample, position: 58 } });
  await command("seek", 58);
  expect(source.latestState()?.page?.media).toMatchObject({ position: 58 });
  await command("focus");
  expect(chrome.tabs.update).toHaveBeenCalledWith(95, { active: true });
  expect(chrome.windows.update).toHaveBeenCalledWith(4, { focused: true });

  expect(data.library ?? []).toEqual([]);
  expect(await receiver.add({ type: "add-page", pageTarget })).toMatchObject({ ok: true });
  expect(await receiver.add({ type: "add-page", pageTarget, liked: true })).toMatchObject({ ok: true });
  expect(data.library).toMatchObject([{ track: { id: trackId, title: "Video", artist: "Channel" }, liked: true, plays: 0 }]);
  expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(95,
    { type: "page-media-command", pageTarget, cmd: "validate", value: undefined }, { frameId: 0, documentId: "source-document" });
  await dashboard({ type: "playlist-create", name: "Remote" });
  const [id] = Object.keys(data.playlists!.items);
  expect(await playlistPicker({ type: "playlist-list", page: true, trackId: trackId!, pageTarget }, sender)).toMatchObject({ ok: true, playlists: [{ id, containsTrack: false }] });
  expect(await playlistPicker({ type: "playlist-add-page", id, trackId: trackId!, pageTarget }, sender)).toMatchObject({ ok: true, id });
  expect(data.playlists!.items[id].tracks).toMatchObject([{ id: trackId, title: "Video" }]);
  expect(await playlistPicker({ type: "playlist-create-page", name: "New remote", trackId: trackId!, pageTarget }, sender)).toMatchObject({ ok: true });

  // Same-URL reload or changed Media Session before a new snapshot is accepted.
  chrome.tabs.sendMessage.mockResolvedValue({ ok: false });
  expect(await receiver.add({ type: "add-page", pageTarget, liked: false })).toMatchObject({ ok: false });
  expect(await playlistPicker({ type: "playlist-add-page", id, trackId: trackId!, pageTarget }, sender)).toMatchObject({ ok: false });
  expect(data.library?.[0].liked).toBe(true);
  chrome.tabs.sendMessage.mockResolvedValue({ ok: true, media: mediaSample });
  chrome.tabs.get.mockResolvedValue({ url: nextWatchUrl });
  chrome.tabs.sendMessage.mockClear();
  expect(await receiver.add({ type: "add-page", pageTarget })).toMatchObject({ ok: false });
  expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  chrome.tabs.onUpdated.emit(95, { url: nextWatchUrl, status: "loading" });
  await popup({ type: "popup-state" });
  expect(receiver.latestState()?.page).toBeUndefined();
  // Even identical text on a different video invalidates the old token.
  await pageState(observedVideo, 95, nextWatchUrl, { documentId: "source-document" });
  expect(receiver.latestState()?.page?.pageTarget).not.toBe(pageTarget);
  expect(await receiver.add({ type: "add-page", pageTarget })).toMatchObject({ ok: false });
  expect(await playlistPicker({ type: "playlist-create-page", name: "Stale", trackId: trackId!, pageTarget }, sender)).toMatchObject({ ok: false });
  receiver.onMessage.emit({ type: "page-command", pageTarget: pageTarget!, cmd: "pause" });
  await vi.waitFor(() => expect(receiver.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "page-command-result", ok: false })));
});

it("removes remote previews when extension playback prepares or starts, and never represents its owned tab", async () => {
  const { chrome, overlayTab, pageState, youtubeTab, popup } = await startBackground({
    library: [libraryEntry], player: { queue: [youtubeTrack], queueIndex: 0, source: "library" },
  });
  const watcher = {
    name: "popup", sender: { id: "test", url: chrome.runtime.getURL("popup.html") },
    onMessage: event<[{ type: string; tabId: number }]>(), onDisconnect: event(), postMessage: vi.fn(),
  };
  chrome.runtime.onConnect.emit(watcher);
  watcher.onMessage.emit({ type: "popup-watch", tabId: 95 });
  overlayTab(95, watchUrl, "source-document");
  const otherSource = overlayTab(96, nextWatchUrl, "other-document");
  const receiver = overlayTab(97, "https://example.com/", "receiver-document");
  await pageState({ ...observedVideo, title: "Other video" }, 96, nextWatchUrl, { documentId: "other-document" });
  await pageState(observedVideo, 95, watchUrl, { documentId: "source-document" });
  expect(receiver.latestState()?.page?.remote).toBe(true);
  const target = receiver.latestState()!.page!.pageTarget!;
  const read = () => popup({ type: "popup-state", tabId: 95 });
  expect(await read()).toMatchObject({ page: { pageTarget: target }, state: { current: { track: { id: youtubeTrack.id } }, playing: false } });
  watcher.postMessage.mockClear();
  expect(await popup({ type: "start-playback", playbackTarget: "tab" })).toEqual({ ok: true });
  expect(chrome.tabs.create).not.toHaveBeenCalled();
  expect(chrome.tabs.update).toHaveBeenCalledExactlyOnceWith(95, { url: "https://www.youtube.com/watch?v=dummyVid001" });
  await vi.waitFor(() => expect(receiver.latestState()?.page).toBeUndefined());
  expect(await read()).not.toHaveProperty("page");
  expect(await read()).toMatchObject({ state: { preparing: true } });
  expect(watcher.postMessage).toHaveBeenCalledWith({ type: "popup-state-changed" });
  watcher.postMessage.mockClear();
  const player = overlayTab(95, "https://www.youtube.com/watch?v=dummyVid001", "player-document");
  const report = youtubeTab(95);
  report({ type: "yt-state", videoId: "dummyVid001", playing: true, paused: false, ended: false, currentTime: 20, duration: 120 });
  await vi.waitFor(() => expect(receiver.latestState()?.state.playing).toBe(true));
  expect(await read()).not.toHaveProperty("page");
  expect(await read()).toMatchObject({ state: { playing: true } });
  expect(watcher.postMessage).toHaveBeenCalledWith({ type: "popup-state-changed" });
  expect(receiver.latestState()?.page).toBeUndefined();
  expect(otherSource.latestState()?.page?.title).toBe("Other video"); // Other tabs' own row remains available.
  expect(await pageState(observedVideo, 95, "https://www.youtube.com/watch?v=dummyVid001", { documentId: "player-document" })).toEqual({ accepted: false });
  expect(player.latestState()).toMatchObject({ isPlayerTab: true, state: { current: { track: youtubeTrack } } });
  expect(player.latestState()?.page).toBeUndefined();
  expect((await chrome.storage.session.get()).pagePlaybackByTab).not.toHaveProperty("95");
  expect(await receiver.add({ type: "add-page", pageTarget: target })).toMatchObject({ ok: false });
  chrome.tabs.sendMessage.mockClear();
  receiver.onMessage.emit({ type: "page-command", pageTarget: target, cmd: "pause" });
  await popup({ type: "popup-state" });
  expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  report({ type: "yt-state", videoId: "dummyVid001", playing: false, paused: true, ended: false, currentTime: 20, duration: 120 });
  await vi.waitFor(() => expect(receiver.latestState()?.page).toMatchObject({ title: "Other video", remote: true }));
  expect(await popup({ type: "popup-state", tabId: 97 })).toMatchObject({ page: { title: "Other video", remote: true } });
});

it.each([
  { url: "https://music.youtube.com/watch?v=okjnCrkO05A", site: "YouTube Music" },
  { url: "https://open.spotify.com/", site: "Spotify" },
])("does not adopt a non-YouTube representative ($site), even with another YouTube preview", async ({ url, site }) => {
  const session: Record<string, unknown> = {};
  const { chrome, dashboard, popup, overlayTab, pageState } = await startBackground({ library: [libraryEntry] }, {}, session);
  overlayTab(95, watchUrl, "youtube-document");
  overlayTab(96, url, "other-document");
  await pageState(observedVideo, 95, watchUrl, { documentId: "youtube-document" });
  await pageState(observedVideo, 96, url, { documentId: "other-document" });
  expect(await popup({ type: "popup-state" })).toMatchObject({ page: { site, remote: true } });
  expect(await dashboard({ type: "play", source: "library" })).toMatchObject({ ok: true });
  expect(chrome.tabs.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pinned: true, active: false }));
  expect(chrome.tabs.update).not.toHaveBeenCalled();
  expect(session).toMatchObject({ playerTabId: 101, playerTabAdopted: false });
});

it("adopts the requesting YouTube tab ahead of a more recent remote source", async () => {
  const { chrome, popup, overlayTab, pageState } = await startBackground({ library: [libraryEntry],
    player: { queue: [youtubeTrack], queueIndex: 0, source: "library" } });
  const own = overlayTab(95, watchUrl, "own-document");
  overlayTab(96, nextWatchUrl, "remote-document");
  await pageState({ ...observedVideo, playing: false }, 95, watchUrl, { documentId: "own-document" });
  await pageState(observedVideo, 96, nextWatchUrl, { documentId: "remote-document" });
  expect(await popup({ type: "popup-state", tabId: 95 })).toMatchObject({ page: { site: "YouTube", playing: false } });
  chrome.tabs.query.mockResolvedValueOnce([{ id: 95, windowId: 2 }]);
  expect(await popup({ type: "start-playback", playbackTarget: "tab" })).toMatchObject({ ok: true });
  expect(chrome.tabs.create).not.toHaveBeenCalled();
  expect(chrome.tabs.update).toHaveBeenCalledExactlyOnceWith(95, { url: "https://www.youtube.com/watch?v=dummyVid001" });
  expect(own.latestState()).toMatchObject({ isPlayerTab: true, state: { preparing: true } });
});

it.each([
  [true, true, false], [true, true, true],
  [true, false, false], [true, false, true],
  [false, true, false], [false, true, true],
  [false, false, false], [false, false, true],
])("updates a YouTube SPA snapshot and thumbnail (music=%s -> music=%s, metadata first=%s)", async (firstMusic, nextMusic, metadataFirst) => {
  const { chrome, pageState, overlayTab } = await startBackground();
  const firstUrl = "https://www.youtube.com/watch?v=dummyVid001";
  const nextUrl = "https://www.youtube.com/watch?v=dummyVid002";
  // In Chrome the frame keeps its initial sender.url through watch-to-watch
  // navigation. Only sender.tab.url (supplied by pageState) follows the video.
  const sender = { documentId: "youtube-document", url: firstUrl, origin: "https://www.youtube.com" };
  const overlay = overlayTab(95, firstUrl, sender.documentId);
  const first = { title: "First", artist: firstMusic ? "Artist" : "First channel", album: firstMusic ? "Album" : undefined, playing: true };
  expect(await pageState(first, 95, firstUrl, sender)).toEqual({ accepted: true });
  expect(overlay.latestState()?.page).toMatchObject({
    title: "First", artist: first.artist, trackId: "yt:dummyVid001", youtubePageKey: "yt:dummyVid001",
    artwork: "https://i.ytimg.com/vi/dummyVid001/hqdefault.jpg",
  });
  const next = { title: "Next", artist: nextMusic ? "Artist" : "Next channel", album: nextMusic ? "Album" : undefined, playing: true };
  if (metadataFirst) {
    expect(await pageState(next, 95, nextUrl, sender)).toEqual({ accepted: true });
    // The sending tab already reflects the transition before tabs.onUpdated.
    expect(overlay.latestState()).toMatchObject({ urlTrackId: "yt:dummyVid002", page: { title: "Next", youtubePageKey: "yt:dummyVid002" } });
  }
  chrome.tabs.onUpdated.emit(95, { url: nextUrl, status: "loading" });
  if (!metadataFirst) {
    await vi.waitFor(() => expect(overlay.latestState()?.page).toBeUndefined());
    expect(await pageState({ cleared: true }, 95, nextUrl, sender)).toEqual({ accepted: true });
    expect(await pageState(next, 95, nextUrl, sender)).toEqual({ accepted: true });
  }
  await vi.waitFor(() => expect(overlay.latestState()?.page).toMatchObject({
    title: "Next", artist: next.artist, trackId: "yt:dummyVid002", youtubePageKey: "yt:dummyVid002",
    artwork: "https://i.ytimg.com/vi/dummyVid002/hqdefault.jpg",
  }));
  expect(overlay.latestState()?.urlTrackId).toBe("yt:dummyVid002");
  chrome.tabs.onUpdated.emit(95, { status: "loading" }, { url: nextUrl });
  await vi.waitFor(() => expect(overlay.latestState()?.page?.title).toBe("Next"));
  const invalid = { title: "Invalid", artist: " ", playing: true };
  expect(await pageState(invalid, 95, nextUrl, { documentId: "other-document" })).toEqual({ accepted: false });
  expect(overlay.latestState()?.page?.title).toBe("Next");
  expect(await pageState(invalid, 95, nextUrl, sender)).toEqual({ accepted: false });
  expect(overlay.latestState()?.page).toBeUndefined();
});

it("keeps an ordinary YouTube video preview out of automatic imports, but allows manual page operations", async () => {
  const { chrome, data, overlayTab, pageState, listen, playlistPicker, popup } = await startBackground();
  const url = "https://www.youtube.com/watch?v=dummyVid001";
  const overlay = overlayTab(95, url, "youtube-document");
  const sender = { id: chrome.runtime.id, url, tab: { id: 95, url } as chrome.tabs.Tab, frameId: 0, documentId: "youtube-document" };
  const video = { title: "【Trails in the Sky 2nd Chapter】Whereabouts of Light Instrumental Ver.", artist: "殲滅天使レン" };
  const trackId = "yt:dummyVid001";
  await vi.waitFor(() => expect(overlay.latestState()).toBeDefined());
  // Drain the recommendation refresh scheduled on worker initialization.
  await vi.advanceTimersByTimeAsync(1_000);
  await popup({ type: "popup-state" });
  const before = structuredClone(data);
  chrome.storage.local.set.mockClear();
  chrome.runtime.sendMessage.mockClear();

  expect(await pageState({ ...video, playing: true }, 95, url, sender)).toEqual({ accepted: true });
  expect(overlay.latestState()?.page).toMatchObject({
    ...video, site: "YouTube", trackId, youtubePageKey: "yt:dummyVid001",
    playing: true, inLibrary: false, liked: false,
  });
  await vi.advanceTimersByTimeAsync(60_000);
  // Even an np-listened sent independently of the content-side guard is rejected.
  expect(await listen(video, url)).toEqual({ accepted: false });
  await popup({ type: "popup-state" });
  expect(data).toEqual(before);
  expect(chrome.storage.local.set).not.toHaveBeenCalled();
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "publish" }));
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "friend-publish" }));
  expect(await chrome.storage.session.get()).not.toHaveProperty("nowPlayingEventIds");
  expect(enrichKeyless).not.toHaveBeenCalled();

  expect(await playlistPicker({ type: "playlist-create-page", name: "BGM", trackId }, sender)).toMatchObject({ ok: true });
  expect(Object.values(data.playlists!.items)[0].tracks).toMatchObject([{ ...video, id: trackId }]);
  const [playlist] = Object.values(data.playlists!.items);
  expect(await playlistPicker({ type: "playlist-list", page: true, trackId }, sender)).toMatchObject({
    ok: true, playlists: [{ id: playlist.id, containsTrack: true }],
  });
  expect(data.library ?? []).toEqual([]);
  expect(await overlay.add({ type: "add-page" })).toMatchObject({ ok: true });
  expect(data.library).toMatchObject([{ track: { ...video, id: trackId }, plays: 0, liked: false, metadataPermission: "manual" }]);
  expect(await overlay.add({ type: "add-page", liked: true })).toMatchObject({ ok: true });
  expect(overlay.latestState()?.page).toMatchObject({ inLibrary: true, liked: true });
  expect(await listen(video, url)).toEqual({ accepted: false });
  expect(data.library).toMatchObject([{ plays: 0, liked: true }]);
});

it("releases the extension's player after a related-video SPA navigation and accepts its ordinary video preview", async () => {
  const session: Record<string, unknown> = {};
  const { chrome, data, dashboard, popup, overlayTab, pageState, youtubeTab } = await startBackground({
    library: [libraryEntry],
  }, {}, session);
  await dashboard({ type: "play", source: "library" });
  const firstUrl = "https://www.youtube.com/watch?v=dummyVid001";
  const nextUrl = "https://www.youtube.com/watch?v=okjnCrkO05A&list=RDokjnCrkO05A&start_radio=1";
  const sender = { documentId: "same-youtube-document", url: firstUrl, origin: "https://www.youtube.com" };
  const overlay = overlayTab(101, firstUrl, sender.documentId);
  const receiver = overlayTab(102, "https://example.com/", "receiver-document");
  youtubeTab(101)({ type: "yt-state", videoId: "dummyVid001", playing: true, paused: false, ended: false, currentTime: 20, duration: 200 });
  await vi.waitFor(() => expect(overlay.latestState()).toMatchObject({ isPlayerTab: true, state: { playing: true } }));
  expect(await pageState({ title: "Track", artist: "Artist", playing: true }, 101, firstUrl, sender)).toEqual({ accepted: false });
  const video = { title: "Related video", artist: "Uploader", playing: true };
  chrome.tabs.get.mockResolvedValue({ url: nextUrl });
  chrome.tabs.onUpdated.emit(101, { url: nextUrl });
  // The first snapshot races with the short autoplay/ended arbitration.
  expect(await pageState(video, 101, nextUrl, sender)).toEqual({ accepted: false });
  await vi.advanceTimersByTimeAsync(1_000);
  await vi.waitFor(() => expect(session.playerTabId).toBeNull());
  expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(101, { type: "np-refresh" }, { frameId: 0 });
  expect(await pageState(video, 101, nextUrl, sender)).toEqual({ accepted: true });
  expect(receiver.latestState()?.page).toMatchObject({ remote: true, title: video.title });
  expect(receiver.latestState()?.page?.youtubePageKey).toBeUndefined();
  expect(overlay.latestState()).toMatchObject({ isPlayerTab: false, state: { playing: false, preparing: false, needsGesture: false,
    playerTabOpen: false, current: { track: youtubeTrack } }, page: { ...video, youtubePageKey: "yt:okjnCrkO05A" } });
  expect(await overlay.add({ type: "add-page" })).toMatchObject({ ok: true });
  expect(data.library).toContainEqual(expect.objectContaining({ track: expect.objectContaining({ title: video.title, artist: video.artist }), plays: 0 }));
  expect(data.player).toMatchObject({ queue: [youtubeTrack], queueIndex: 0 });
  expect(chrome.tabs.remove).not.toHaveBeenCalled();
  expect(await popup({ type: "start-playback" })).toEqual({ ok: true });
  expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
  expect(session).toMatchObject({ playerTabId: 101, playerTabAdopted: true });
  expect(chrome.tabs.update).toHaveBeenCalledExactlyOnceWith(101, { url: firstUrl });
  expect(overlay.latestState()).toMatchObject({ isPlayerTab: true, state: { preparing: true } });
  expect(overlay.latestState()?.page).toBeUndefined();
  expect(receiver.latestState()?.page).toBeUndefined();
  expect(session.pagePlaybackByTab).toEqual({});
  // tabs.onUpdated may deliver the old SPA URL after adoption.
  chrome.tabs.get.mockResolvedValue({ url: firstUrl });
  chrome.tabs.onUpdated.emit(101, { url: nextUrl });
  await popup({ type: "popup-state" });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(session.playerTabId).toBe(101);
});

it("does not store an ordinary YouTube video snapshot without auto-import consent", async () => {
  const { chrome, overlayTab, pageState } = await startBackground({
    consent: { version: 1, decidedAt: 1, global: "off", autoImport: false, allSites: false },
  });
  const url = "https://www.youtube.com/watch?v=dummyVid001";
  const overlay = overlayTab(95, url, "youtube-document");
  const receiver = overlayTab(96, "https://example.com/", "receiver-document");
  await vi.waitFor(() => expect(overlay.latestState()).toBeDefined());
  expect(await pageState({ title: "Video", artist: "Channel", playing: true }, 95, url, { documentId: "youtube-document" })).toEqual({ accepted: false });
  expect(overlay.latestState()?.page).toBeUndefined();
  expect(receiver.latestState()?.page).toBeUndefined();
  expect(await chrome.storage.session.get()).not.toHaveProperty("pagePlaybackByTab");
});

it("validates the extension, top frame, tab, host and metadata before storing a page snapshot", async () => {
  const { chrome, pageState } = await startBackground();
  for (const url of ["https://open.spotify.com.example.invalid/", "http://open.spotify.com/", "https://open.spotify.com:8443/"]) {
    expect(await pageState(spotifyPageTrack, 95, url)).toEqual({ accepted: false });
  }
  const url = "https://open.spotify.com/";
  for (const sender of [{ id: "other" }, { frameId: 1 }, { tab: undefined }]) {
    expect(await pageState(spotifyPageTrack, 95, url, sender)).toEqual({ accepted: false });
    expect(await pageState({ cleared: true }, 95, url, sender)).toEqual({ accepted: false });
  }
  expect(await pageState({ ...spotifyPageTrack, artist: " " })).toEqual({ accepted: false });
  expect(chrome.storage.session.set).not.toHaveBeenCalled();
});

it("adds and rates the page track without changing the 30-second play receipt", async () => {
  const { data, overlayTab, pageState, listen } = await startBackground();
  const overlay = overlayTab();
  const other = overlayTab(96, "https://open.spotify.com/");
  await pageState(spotifyPageTrack);
  expect(await other.add({ type: "add-page" })).toMatchObject({ type: "overlay-result", ok: false });
  expect(await overlay.add({ type: "add-page" })).toEqual({ type: "overlay-result", ok: true });
  expect(data.library).toEqual([expect.objectContaining({
    track: expect.objectContaining({ spotifyId: dummySpotifyTrackId }), source: "Spotify", liked: false, plays: 0,
  })]);
  expect(overlay.latestState()?.page).toMatchObject({ inLibrary: true, liked: false });
  await vi.waitFor(() => expect(data.library?.[0].metaCheckedAt).toEqual(expect.any(Number)));

  await pageState({ ...spotifyPageTrack, title: "Renamed Track", playing: false });
  expect(await overlay.add({ type: "add-page", liked: true })).toMatchObject({ ok: true });
  expect(overlay.latestState()?.page).toMatchObject({ inLibrary: true, liked: true });
  expect(await overlay.add({ type: "add-page" })).toMatchObject({ ok: true });
  expect(data.library).toEqual([expect.objectContaining({ liked: true, plays: 0 })]);
  expect(await listen({ title: "Renamed Track", artist: spotifyPageTrack.artist, spotifyId: dummySpotifyTrackId })).toEqual({ accepted: true });
  expect(data.library).toEqual([expect.objectContaining({ liked: true, plays: 1 })]);
  expect(await overlay.add({ type: "add-page", liked: false })).toMatchObject({ ok: true });
  expect(overlay.latestState()?.page).toMatchObject({ inLibrary: true, liked: false });
  expect(data.library).toEqual([expect.objectContaining({ liked: false, plays: 1 })]);
});

it("likes a new page track directly and deduplicates an existing track by title and artist", async () => {
  const { data, overlayTab, pageState } = await startBackground({ library: [{ ...libraryEntry, disliked: true }] });
  const overlay = overlayTab();
  await pageState({ ...spotifyPageTrack, title: "Track (Lyrics)", artist: "Artist" });
  expect(overlay.latestState()?.page).toMatchObject({ inLibrary: true, liked: false });
  expect(await overlay.add({ type: "add-page", liked: true })).toMatchObject({ ok: true });
  expect(data.library).toEqual([expect.objectContaining({
    liked: true, disliked: false, plays: 0,
    track: expect.objectContaining({ youtubeId: "dummyVid001", spotifyId: dummySpotifyTrackId }),
  })]);

  const appleUrl = "https://music.apple.com/jp/";
  const apple = overlayTab(96, appleUrl);
  await pageState(spotifyPageTrack, 96, appleUrl);
  expect(await apple.add({ type: "add-page", liked: true })).toMatchObject({ ok: true });
  expect(data.library?.[1]).toMatchObject({ source: "Apple Music", liked: true, plays: 0 });
  expect(data.library?.[1].track.spotifyId).toBeUndefined();
});

// The tab URL is current after SPA navigation; the frame's sender.url stays at the first video.
async function playingVideoPage(origin: string, library: LibraryEntry[] = []) {
  const background = await startBackground({ library });
  const url = `${origin}/watch?v=dummyVid001`;
  const sender = { documentId: "video-document", url: `${origin}/watch?v=dummyVid000`, origin };
  const overlay = background.overlayTab(95, url, sender.documentId, sender.url);
  background.chrome.tabs.get.mockResolvedValue({ url });
  background.chrome.tabs.sendMessage.mockResolvedValue({ ok: true, media: mediaSample });
  await background.pageState(observedVideo, 95, url, sender);
  const { pageTarget, trackId } = overlay.latestState()!.page!;
  const pageSender = { id: "test", frameId: 0, documentId: sender.documentId, tab: { id: 95, url } as chrome.tabs.Tab };
  return { ...background, overlay, pageSender, pageTarget: pageTarget!, trackId: trackId! };
}

const linkedVideo = { id: "yt:dummyVid001", youtubeId: "dummyVid001" };

it.each(["https://www.youtube.com", "https://music.youtube.com"])(
  "keeps the video link when the playing page is added from the overlay on %s", async (origin) => {
    const { chrome, data, overlay, pageTarget } = await playingVideoPage(origin);
    expect(await overlay.add({ type: "add-page", pageTarget, liked: true })).toMatchObject({ ok: true });
    expect(data.library).toMatchObject([{ track: { ...linkedVideo, title: "Video" } }]);
    // Saved backups and shared lists carry the video ID that the watch URL is built from.
    expect(portableTrack(data.library![0].track)).toMatchObject(linkedVideo);
    await vi.waitFor(() => expect(chrome.runtime.sendMessage.mock.calls.map(([message]) => message)
      .filter(message => message.type === "publish").at(-1)?.tracks)
      .toMatchObject([{ track: linkedVideo }]));
  });

it("keeps the video link when the playing page is added from the popup", async () => {
  const { data, popup, pageTarget } = await playingVideoPage("https://www.youtube.com");
  expect(await popup({ type: "popup-add-page", tabId: 95, pageTarget })).toEqual({ ok: true });
  expect(data.library).toMatchObject([{ track: linkedVideo }]);
});

it("keeps the video link when the playing page is added to a playlist", async () => {
  const { data, playlistPicker, pageSender, pageTarget, trackId } = await playingVideoPage("https://music.youtube.com");
  expect(await playlistPicker({ type: "playlist-create-page", name: "Videos", trackId, pageTarget }, pageSender))
    .toMatchObject({ ok: true });
  expect(Object.values(data.playlists!.items)[0].tracks).toMatchObject([linkedVideo]);
});

it.each([["add-current", "add-page"], ["add-page", "add-current"]] as const)(
  "keeps one entry when the same video is added by %s and then %s", async (first, second) => {
    const { data, overlay, pageTarget } = await playingVideoPage("https://www.youtube.com");
    vi.mocked(fetchYouTubeTrack).mockResolvedValue(youtubeTrack);
    const add = (type: typeof first | typeof second) => overlay.add(type === "add-page" ? { type, pageTarget } : { type });
    expect(await add(first)).toMatchObject({ ok: true });
    expect(await add(second)).toMatchObject({ ok: true, alreadyAdded: true });
    expect(data.library).toHaveLength(1);
    expect(data.library![0].track).toMatchObject(linkedVideo);
  });

it("fills in the missing video link when the playing page matches a saved song", async () => {
  const id = externalTrackId("Channel", "Video");
  const { data, overlay, pageTarget } = await playingVideoPage("https://www.youtube.com",
    [{ ...libraryEntry, track: { id, title: "Video", artist: "Channel", tags: [] } }]);
  expect(await overlay.add({ type: "add-page", pageTarget })).toMatchObject({ ok: true, alreadyAdded: true });
  expect(data.library).toHaveLength(1);
  expect(data.library![0].track).toMatchObject(linkedVideo);
  expect(data.library![0].aliasKeys).toEqual(expect.arrayContaining([id, "yt:dummyVid001"]));
});

it("keeps a saved song's own video link when the playing page is another video of it", async () => {
  const saved = { id: "yt:dummyVid002", youtubeId: "dummyVid002", title: "Video", artist: "Channel", tags: [] };
  const { data, overlay, pageTarget } = await playingVideoPage("https://www.youtube.com", [{ ...libraryEntry, track: saved }]);
  expect(await overlay.add({ type: "add-page", pageTarget })).toMatchObject({ ok: true, alreadyAdded: true });
  expect(data.library).toHaveLength(1);
  expect(data.library![0].track).toMatchObject({ id: saved.id, youtubeId: saved.youtubeId });
});

it("counts an Apple Music play on the manually added entry after enrichment changes its identity", async () => {
  vi.mocked(enrichKeyless).mockImplementation(async (track) => ({
    ...track, title: "Official Track", artist: "Official Artist",
  }));
  const appleUrl = "https://music.apple.com/jp/";
  const { data, overlayTab, pageState, listen } = await startBackground();
  const overlay = overlayTab(95, appleUrl);
  await pageState({ title: "Page Track", artist: "Page Artist", playing: true }, 95, appleUrl);
  expect(await overlay.add({ type: "add-page" })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(data.library?.[0].track).toMatchObject({
    title: "Official Track", artist: "Official Artist",
  }));

  expect(await listen({ title: "Page Track", artist: "Page Artist" }, appleUrl)).toEqual({ accepted: true });

  expect(data.library).toEqual([expect.objectContaining({
    track: expect.objectContaining({ title: "Official Track", artist: "Official Artist" }), plays: 1,
  })]);
});

it("reuses the manually added Apple Music entry after enrichment changes its identity", async () => {
  vi.mocked(enrichKeyless).mockImplementation(async (track) => ({
    ...track, title: "Official Track", artist: "Official Artist",
  }));
  const appleUrl = "https://music.apple.com/jp/";
  const { data, overlayTab, pageState } = await startBackground();
  const overlay = overlayTab(95, appleUrl);
  await pageState({ title: "Page Track", artist: "Page Artist", playing: true }, 95, appleUrl);
  expect(await overlay.add({ type: "add-page" })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(data.library?.[0].track).toMatchObject({
    title: "Official Track", artist: "Official Artist",
  }));

  expect(await overlay.add({ type: "add-page", liked: true })).toMatchObject({ ok: true });

  expect(data.library).toEqual([expect.objectContaining({
    track: expect.objectContaining({ title: "Official Track", artist: "Official Artist" }), liked: true, plays: 0,
  })]);
});

it.each([
  ["track", dummySpotifyTrackId], ["album", "DummySpotifyAlbumId001"], ["playlist", "DummySpotifyListId0001"],
])("imports the live Spotify %s page through the overlay without any playback", async (type, id) => {
  const { chrome, data, overlayTab } = await startBackground({
    settings: { ...defaultSettings, spotifyClientId: "client" },
    spotifyAuth: { ...auth, expiresAt: Date.now() + 60_000 },
  });
  const overlay = overlayTab();
  chrome.tabs.get.mockResolvedValue({ url: `https://open.spotify.com/intl-ja/${type}/${id}` });
  const track = { id: dummySpotifyTrackId, name: "Page Track", artists: [{ name: "Page Artist" }] };
  const payload = type === "track" ? track
    : type === "album" ? { tracks: { items: [track] } } : { items: [{ track }] };
  const fetch = vi.fn(async () => Response.json(payload));
  vi.stubGlobal("fetch", fetch);
  expect(await overlay.add({ type: "add-page-url" })).toEqual({ type: "overlay-result", ok: true });
  const path = type === "playlist" ? `playlists/${id}/tracks?limit=50&offset=0` : `${type}s/${id}`;
  expect(fetch).toHaveBeenCalledExactlyOnceWith(`https://api.spotify.com/v1/${path}`, expect.objectContaining({
    headers: { Authorization: "Bearer access" },
  }));
  expect(data.library).toEqual([expect.objectContaining({ track: expect.objectContaining({ spotifyId: dummySpotifyTrackId }) })]);
});

it("rejects unsupported and mismatched overlay URLs without fetching", async () => {
  const { chrome, overlayTab } = await startBackground();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const overlay = overlayTab();
  for (const url of ["https://open.spotify.com/search", "https://open.spotify.com/track/dummy",
    `https://open.spotify.com.example.invalid/track/${dummySpotifyTrackId}`]) {
    chrome.tabs.get.mockResolvedValue({ url });
    expect(await overlay.add({ type: "add-page-url" })).toMatchObject({ ok: false });
  }
  const apple = overlayTab(96, "https://music.apple.com/jp/");
  chrome.tabs.get.mockResolvedValue({ url: `https://open.spotify.com/track/${dummySpotifyTrackId}` });
  expect(await apple.add({ type: "add-page-url" })).toMatchObject({ ok: false });
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects the same song with autoImport off and confirms the retry after enabling it", async () => {
  const { data, dashboard, listen } = await startBackground();
  const event = { eventId: crypto.randomUUID() };
  await dashboard({ type: "consent-update", global: "share", autoImport: false, allSites: false });
  expect(await listen(event)).toEqual({ accepted: false });
  expect(data.library ?? []).toEqual([]);
  await dashboard({ type: "consent-update", global: "share", autoImport: true, allSites: false });
  expect(await listen(event)).toEqual({ accepted: true });
  expect(data.library).toEqual([expect.objectContaining({ plays: 1, source: "Spotify" })]);
  await vi.waitFor(() => expect(data.library?.[0].metaCheckedAt).toEqual(expect.any(Number)));
  await vi.advanceTimersByTimeAsync(0);
});

it("accepts retries once and ignores observations when import is disabled after a worker restart", async () => {
  const session = {};
  const first = await startBackground({ library: [libraryEntry] }, {}, session);
  Object.assign(first.data, { lyricsConsent: { version: 1, decidedAt: 1, enabled: true },
    lyricsCache: { dummy: { at: 1, result: { status: "not-found" } } } });
  const event = { eventId: crypto.randomUUID() };
  // The caller may retry before seeing the first response.
  expect(await Promise.all([first.listen(event), first.listen(event)])).toEqual([{ accepted: true }, { accepted: true }]);
  expect(first.data.library?.[0].plays).toBe(1);
  expect(first.chrome.storage.local.set.mock.calls.filter(([patch]) => patch.library)).toHaveLength(1);

  vi.clearAllTimers();
  vi.resetModules();
  const restarted = await startBackground(first.data, {}, session);
  await restarted.dashboard({ type: "consent-update", global: "share", autoImport: false, allSites: false });
  expect(await restarted.listen(event)).toEqual({ accepted: false });
  expect(restarted.data.library?.[0].plays).toBe(1);
  expect(restarted.chrome.storage.local.set.mock.calls.filter(([patch]) => patch.library)).toHaveLength(0);

  await restarted.dashboard({ type: "consent-update", global: "share", autoImport: true, allSites: false });
  expect(await restarted.listen({ eventId: crypto.randomUUID() })).toEqual({ accepted: true });
  expect(restarted.data.library?.[0].plays).toBe(2);
});

it("recovers a saved play when the session write failed before the worker restarted", async () => {
  const session = {};
  const first = await startBackground({ library: [libraryEntry] }, {}, session);
  const event = { eventId: crypto.randomUUID() };
  first.chrome.storage.session.set.mockRejectedValueOnce(new Error("session write interrupted"));
  expect(await first.listen(event)).toEqual({ accepted: false });
  expect(first.data.library?.[0].plays).toBe(1);
  expect(first.data.pendingNowPlayingEventId).toBe(event.eventId);

  vi.clearAllTimers();
  vi.resetModules();
  const restarted = await startBackground(first.data, {}, session);
  expect(await restarted.listen(event)).toEqual({ accepted: true });
  expect(restarted.data.library?.[0].plays).toBe(1);
  expect(restarted.data.pendingNowPlayingEventId).toBeUndefined();
  expect(session).toEqual({ nodeId: "self", nowPlayingEventIds: [event.eventId] });
});

it("keeps the latest 200 acknowledged play IDs in session storage", async () => {
  const prior = Array.from({ length: 200 }, () => crypto.randomUUID());
  const session = { nowPlayingEventIds: prior };
  const { data, listen } = await startBackground({ library: [libraryEntry] }, {}, session);
  const eventId = crypto.randomUUID();
  expect(await listen({ eventId })).toEqual({ accepted: true });
  expect(session.nowPlayingEventIds).toEqual([...prior.slice(1), eventId]);
  expect(await listen({ eventId: prior[1] })).toEqual({ accepted: true });
  expect(data.library?.[0].plays).toBe(1);
});

it("records a playback on an existing track using its normalized artist and title", async () => {
  const { data, listen } = await startBackground({ library: [libraryEntry] });
  expect(await listen({ title: " ＴＲＡＣＫ ", artist: "artist" }, "https://music.apple.com/jp/")).toEqual({ accepted: true });
  expect(data.library).toEqual([{
    ...libraryEntry, plays: 1, lastPlayedAt: expect.any(Number), updatedAt: expect.any(Number),
    aliasKeys: expect.arrayContaining(["yt:dummyVid001", "ta:artist|track", expect.stringMatching(/^ext:/)]),
  }]);
});

it("logs each counted play on the device and keeps the log out of LocalData, backups and every sent message", async () => {
  // Nothing is shared, so no message may carry a test track for any reason.
  const { chrome, data, dashboard, listen } = await startBackground({ library: [libraryEntry], settings: { ...defaultSettings, autoImport: true, shareByDefault: false } });
  const stored = data as Record<string, unknown>;
  const monthKey = listeningLogMonthKey(localMonthKey(Date.now()));
  const today = localDateKey(Date.now());
  expect(await listen()).toEqual({ accepted: true });
  expect(await listen({ title: "Dummy other", artist: "Dummy artist" })).toEqual({ accepted: true });
  await vi.waitFor(() => expect(Object.values((stored[monthKey] as Record<string, Record<string, number>>)?.[today] ?? {})).toEqual([1, 1]));
  expect(stored[monthKey]).toEqual({ [today]: { "yt:dummyVid001": 1, [data.library![1].track.id]: 1 } });
  expect(stored.listeningLogTracks).toMatchObject({ "yt:dummyVid001": { title: "Track", artist: "Artist" } });

  await dashboard({ type: "settings-update", settings: { listeningLogEnabled: false } });
  expect(await listen()).toEqual({ accepted: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(data.library![0].plays).toBe(2);
  expect((stored[monthKey] as Record<string, Record<string, number>>)[today]["yt:dummyVid001"]).toBe(1);

  const local = await readLocal();
  expect(Object.keys(local).filter(key => key.startsWith("listeningLog"))).toEqual([]);
  expect(JSON.stringify(createVaultSnapshot(local))).not.toContain("listeningLog");
  const sent = [...chrome.runtime.sendMessage.mock.calls, ...chrome.tabs.sendMessage.mock.calls];
  expect(sent.length).toBeGreaterThan(0);
  for (const marker of ["listeningLog", "dummyVid001", data.library![1].track.id, "Dummy other"]) expect(JSON.stringify(sent)).not.toContain(marker);

  const erasedAt = Date.now();
  expect(await dashboard({ type: "clear-data" })).toEqual({ ok: true });
  // Recording restarts from the time of the erase.
  expect(Object.keys(stored).filter(key => key.startsWith("listeningLog"))).toEqual(["listeningLogMeta"]);
  expect(stored.listeningLogMeta).toEqual({ version: 1, startedAt: expect.any(Number), months: [] });
  expect((stored.listeningLogMeta as { startedAt: number }).startedAt).toBeGreaterThanOrEqual(erasedAt);
});

it("erases only the listening log from the Recap and restarts it now", async () => {
  const { data, dashboard, listen } = await startBackground({ library: [libraryEntry] });
  const stored = data as Record<string, unknown>;
  expect(await listen()).toEqual({ accepted: true });
  await vi.waitFor(() => expect(stored[listeningLogMonthKey(localMonthKey(Date.now()))]).toBeDefined());
  const erasedAt = Date.now();
  expect(await dashboard({ type: "listening-log-clear" })).toEqual({ ok: true });
  expect(Object.keys(stored).filter(key => key.startsWith("listeningLog"))).toEqual(["listeningLogMeta"]);
  expect((stored.listeningLogMeta as { startedAt: number }).startedAt).toBeGreaterThanOrEqual(erasedAt);
  expect(data.library).toEqual([expect.objectContaining({ plays: 1 })]);
});

it("keeps a Spotify track out of the GLOBAL payload even with sharing enabled", async () => {
  const spotifyId = "0123456789012345678901";
  const { chrome, data, listen } = await startBackground({ settings: { ...defaultSettings, shareByDefault: true } });
  listen({ spotifyId, artwork: "https://untrusted.example/art.jpg" });
  await vi.waitFor(() => expect(data.library?.[0].metaCheckedAt).toEqual(expect.any(Number)));
  expect(data.library).toEqual([expect.objectContaining({
    track: expect.objectContaining({ id: `sp:${spotifyId}`, spotifyId, artwork: undefined }),
    liked: false, shared: true, plays: 1, source: "Spotify", lastPlayedAt: expect.any(Number),
  })]);
  const payloads = chrome.runtime.sendMessage.mock.calls.map(([message]) => message)
    .filter(message => message.type === "publish");
  expect(payloads.length).toBeGreaterThan(0);
  expect(payloads.flatMap(message => message.tracks)).toEqual([]);
});

it("keeps a Spotify entry unpublished after the user supplies its YouTube link", async () => {
  const spotifyId = "0123456789012345678901";
  const track = { ...youtubeTrack, id: `sp:${spotifyId}`, spotifyId, youtubeId: undefined };
  const { chrome, dashboard, data } = await startBackground({
    library: [{ ...eligibleEntry, track, shared: true, liked: true, metaCheckedAt: 1 }],
  });
  const publishedTracks = () => chrome.runtime.sendMessage.mock.calls
    .map(([message]) => message).filter(message => message.type === "publish").map(message => message.tracks);
  expect(publishedTracks()).toEqual([[]]);

  vi.mocked(fetchYouTubeTrack).mockResolvedValueOnce(youtubeTrack);
  await dashboard({ type: "library-add", url: "https://youtu.be/dummyVid001" });
  expect(data.library?.[0].userYouTubeId).toBe("dummyVid001");
  // The merged row keeps the Spotify title and tags, so the YouTube link must not lift the restriction.
  expect(data.library?.[0].track).toEqual(expect.objectContaining({ id: "yt:dummyVid001", spotifyId }));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(publishedTracks().flat()).toEqual([]);
});

it("keeps a new ID-less entry local even when sharing is selected", async () => {
  const { chrome, data, listen } = await startBackground({ settings: { ...defaultSettings, shareByDefault: true } });
  listen({}, "https://music.amazon.co.jp/");
  await vi.waitFor(() => expect(data.library?.[0].metaCheckedAt).toEqual(expect.any(Number)));
  expect(data.library?.[0]).toMatchObject({ track: { id: expect.stringMatching(/^ext:/) }, source: "Amazon Music", shared: true });
  await vi.waitFor(() => expect(chrome.runtime.sendMessage).toHaveBeenCalledTimes(2));
  expect(chrome.runtime.sendMessage.mock.calls.every(([message]) => message.tracks.length === 0)).toBe(true);
});

it("imports YouTube music Media Session notifications and ignores unclassified videos and its own player", async () => {
  const owned = { ...youtubeTrack, title: "Owned" };
  const { data, listen, pageState } = await startBackground({
    player: { queue: [owned], queueIndex: 0, source: "library" },
  }, {}, { playerTabId: 101 });
  const url = "https://www.youtube.com/watch?v=dummyVid001";
  const track = { title: "Track", artist: "Artist", album: "Album" };
  expect(await pageState({ ...track, playing: true }, 101, url)).toEqual({ accepted: false });
  expect(await listen({ title: "Game Review", artist: "Channel" }, url)).toEqual({ accepted: false });
  expect(await listen(track, url)).toEqual({ accepted: true });
  expect(data.library).toEqual([expect.objectContaining({
    track: expect.objectContaining({ id: expect.stringMatching(/^ext:/), title: "Track", artist: "Artist" }),
    plays: 1, source: "YouTube",
  })]);
  await vi.waitFor(() => expect(enrichKeyless).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Track", artist: "Artist" }), expect.any(Object),
  ));
});

function dashboardMocks(chrome: Awaited<ReturnType<typeof startBackground>>['chrome'], tab?: { documentUrl: string; tabId: number; windowId: number }) {
  const tabs = { create: vi.fn(), update: vi.fn().mockResolvedValue({}) };
  const windows = { update: vi.fn().mockResolvedValue({}) };
  Object.assign(chrome.tabs, tabs);
  Object.assign(chrome, { windows });
  chrome.runtime.getContexts.mockImplementation(async (filter: { contextTypes?: string[] }) => filter.contextTypes?.includes("TAB")
    ? (tab ? [{ contextType: "TAB", ...tab }] : [])
    : [{ contextId: "offscreen" }]);
  return { tabs, windows };
}

it("focuses an already-open dashboard tab instead of creating another one", async () => {
  const { chrome, popup } = await startBackground();
  const { tabs, windows } = dashboardMocks(chrome, { documentUrl: "chrome-extension://test/dashboard.html#settings", tabId: 41, windowId: 7 });
  expect(await popup({ type: "open-dashboard" })).toEqual({ ok: true });
  expect(tabs.update).toHaveBeenCalledWith(41, { active: true });
  expect(windows.update).toHaveBeenCalledWith(7, { focused: true });
  expect(tabs.create).not.toHaveBeenCalled();
});

it("opens a new dashboard tab when none is open (other extension pages do not count)", async () => {
  const { chrome, popup } = await startBackground();
  const { tabs } = dashboardMocks(chrome, { documentUrl: "chrome-extension://test/other.html", tabId: 3, windowId: 1 });
  expect(await popup({ type: "open-dashboard" })).toEqual({ ok: true });
  expect(tabs.create).toHaveBeenCalledWith({ url: "chrome-extension://test/dashboard.html" });
  expect(tabs.update).not.toHaveBeenCalled();
});

it("hides only the source tab and supports undo and popup re-show", async () => {
  const { data, overlayTab, chrome, popup } = await startBackground();
  const source = overlayTab(1, "https://music.example.test/listen");
  const other = overlayTab(2, "https://music.example.test/other");
  chrome.tabs.get.mockResolvedValue({ url: "https://music.example.test/listen" });
  expect(await source.visibility({ type: "overlay-hide", scope: "tab" })).toMatchObject({
    type: "overlay-visibility-result", request: "overlay-hide", scope: "tab", ok: true, changed: true,
  });
  await vi.waitFor(() => {
    expect(source.latestState()).toMatchObject({ tabHidden: true, siteHidden: false, state: { overlayEnabled: true } });
    expect(other.latestState()).toMatchObject({ tabHidden: false, siteHidden: false });
  });
  expect(data.settings).toMatchObject({ overlayEnabled: true, overlayHiddenSites: [] });
  expect(await popup({ type: "popup-state", tabId: 1 })).toMatchObject({ tabHidden: true });
  expect(await source.visibility({ type: "overlay-unhide", scope: "tab" })).toMatchObject({ ok: true, changed: true });
  expect(source.latestState()).toMatchObject({ tabHidden: false });
  expect(await source.visibility({ type: "overlay-hide", scope: "tab" })).toMatchObject({ ok: true, changed: true });
  expect(await popup({ type: "popup-overlay", scope: "tab", tabId: 1, visible: true })).toEqual({ ok: true });
  expect(source.latestState()).toMatchObject({ tabHidden: false });
});

it("persists dashboard site hiding by hostname and broadcasts it only to matching tabs", async () => {
  const { data, overlayTab, chrome, dashboard } = await startBackground();
  const source = overlayTab(1, "https://MUSIC.example.test:8443/listen");
  const sameSite = overlayTab(2, "", "second-document", "http://music.example.test/other");
  const otherSite = overlayTab(3, "https://other.music.example.test/");
  expect(await dashboard({ type: "overlay-hide", scope: "site", host: "music.example.test" })).toEqual({ ok: true });
  expect(data.settings?.overlayHiddenSites).toEqual(["music.example.test"]);
  await vi.waitFor(() => {
    expect(source.latestState()).toMatchObject({ siteHidden: true, state: { overlayEnabled: true } });
    expect(sameSite.latestState()).toMatchObject({ siteHidden: true });
    expect(otherSite.latestState()).toMatchObject({ siteHidden: false });
  });
  chrome.storage.local.set.mockClear();
  expect(await dashboard({ type: "overlay-hide", scope: "site", host: "music.example.test" })).toEqual({ ok: true });
  expect(chrome.storage.local.set).not.toHaveBeenCalled();
  expect(await dashboard({ type: "overlay-unhide", scope: "site", host: "music.example.test" })).toEqual({ ok: true });
  expect(data.settings?.overlayHiddenSites).toEqual([]);
  await vi.waitFor(() => expect(sameSite.latestState()).toMatchObject({ siteHidden: false }));
});

it("restores a saved hidden site from the dashboard while leaving other sites hidden", async () => {
  const { data, dashboard, overlayTab } = await startBackground({
    settings: { ...defaultSettings, overlayHiddenSites: ["music.example.test", "other.example.test"] },
  });
  const hidden = overlayTab(1, "https://music.example.test/");
  await vi.waitFor(() => expect(hidden.latestState()).toMatchObject({ siteHidden: true }));
  expect(await dashboard({ type: "overlay-unhide", scope: "site", host: "music.example.test" })).toEqual({ ok: true });
  expect(data.settings?.overlayHiddenSites).toEqual(["other.example.test"]);
  await vi.waitFor(() => expect(hidden.latestState()).toMatchObject({ siteHidden: false }));
});

it("broadcasts popup global visibility changes while playback keeps running", async () => {
  const { data, overlayTab, youtubeTab, popup } = await startBackground({
    settings: { ...defaultSettings, overlayHiddenSites: ["hidden.example.test"] },
    player: { queue: [youtubeTrack], queueIndex: 0, source: "library" },
  }, {}, { playerTabId: 7 });
  const sendYoutube = youtubeTab(7);
  const source = overlayTab(1, "", "http-document", "https://music.example.test/");
  const other = overlayTab(2, "https://other.example.test/");
  sendYoutube({
    type: "yt-state", videoId: youtubeTrack.youtubeId!, currentTime: 4, duration: 120,
    paused: false, ended: false, meta: { title: "Track", channel: "Artist", keywords: [] },
  });
  await vi.waitFor(() => expect(source.latestState()).toMatchObject({ state: { playing: true, overlayEnabled: true } }));
  expect(await popup({ type: "settings-update", settings: { overlayEnabled: false } })).toEqual({ ok: true });
  expect(data.settings).toMatchObject({ overlayEnabled: false, overlayHiddenSites: ["hidden.example.test"] });
  await vi.waitFor(() => {
    expect(source.latestState()).toMatchObject({ state: { playing: true, overlayEnabled: false } });
    expect(other.latestState()).toMatchObject({ state: { playing: true, overlayEnabled: false } });
  });
  expect(await popup({ type: "settings-update", settings: { overlayEnabled: true } })).toEqual({ ok: true });
  expect(data.settings).toMatchObject({ overlayEnabled: true, overlayHiddenSites: ["hidden.example.test"] });
  await vi.waitFor(() => expect(other.latestState()).toMatchObject({ state: { playing: true, overlayEnabled: true } }));
});

it("acknowledges an overlay UI save only to its sender and keeps other tabs' positions", async () => {
  const initial = { x: 50, y: 50, minimized: false };
  const { data, overlayTab } = await startBackground({ overlayUiDefault: initial });
  const sender = overlayTab(1);
  const sameTab = overlayTab(1);
  const otherTab = overlayTab(2);
  await vi.waitFor(() => expect(otherTab.latestState()?.overlayUi).toEqual(initial));
  const moved = { x: 80, y: 100, minimized: true };

  sender.onMessage.emit({ type: "overlay-ui", overlayUi: moved, requestId: 7 });
  await vi.waitFor(() => expect(sameTab.latestState()?.overlayUi).toEqual(moved));
  expect(sender.postMessage.mock.calls.slice(-2).map(([message]) => message)).toEqual([
    { type: "overlay-ui-saved", requestId: 7 }, expect.objectContaining({ type: "state", overlayUi: moved }),
  ]);
  expect(sameTab.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "overlay-ui-saved" }));
  expect(otherTab.latestState()?.overlayUi).toEqual(initial);
  expect(data.overlayUiDefault).toEqual(moved);
});

it("rejects iframe overlay ports even when their URL matches the tab", async () => {
  const { data, overlayTab } = await startBackground({ settings: defaultSettings });
  const iframe = overlayTab(1, "https://music.example.test/", undefined, "https://music.example.test/frame", 4);
  iframe.onMessage.emit({ type: "overlay-hide", scope: "tab" });
  await Promise.resolve();
  expect(data.settings?.overlayHiddenSites).toEqual([]);
  expect(data.settings?.overlayEnabled).toBe(true);
  expect(iframe.postMessage).not.toHaveBeenCalled();
});

it("caps hidden hostnames at 200 and allows another one after restoring a saved site", async () => {
  const sites = Array.from({ length: 200 }, (_, index) => `site-${index}.example.test`);
  const { data, dashboard } = await startBackground({
    settings: { ...defaultSettings, overlayHiddenSites: sites.slice(0, -1) },
  });
  const last = { type: "overlay-hide", scope: "site", host: sites[199] } as const;
  const extra = { type: "overlay-hide", scope: "site", host: "extra.example.test" } as const;
  expect(await dashboard(last)).toEqual({ ok: true });
  expect(await dashboard(extra)).toMatchObject({ ok: false, error: expect.stringContaining("200") });
  expect(await dashboard(last)).toEqual({ ok: true });
  expect(data.settings?.overlayHiddenSites).toEqual(sites);
  expect(await dashboard({ type: "overlay-unhide", scope: "site", host: sites[0] })).toEqual({ ok: true });
  expect(await dashboard(extra)).toEqual({ ok: true });
  expect(data.settings?.overlayHiddenSites).toEqual([...sites.slice(1), "extra.example.test"]);
});

it("focuses settings in an existing dashboard from the popup", async () => {
  const { chrome, popup } = await startBackground();
  const { tabs, windows } = dashboardMocks(chrome, { documentUrl: "chrome-extension://test/dashboard.html", tabId: 41, windowId: 7 });
  expect(await popup({ type: "open-dashboard", settings: true })).toEqual({ ok: true });
  expect(tabs.update).toHaveBeenCalledWith(41, {
    active: true, url: "chrome-extension://test/dashboard.html#settings-overlay",
  });
  expect(windows.update).toHaveBeenCalledWith(7, { focused: true });
  expect(tabs.create).not.toHaveBeenCalled();
});

it("opens a new dashboard on settings from the popup", async () => {
  const { chrome, popup } = await startBackground();
  const { tabs } = dashboardMocks(chrome);
  expect(await popup({ type: "open-dashboard", settings: true })).toEqual({ ok: true });
  expect(tabs.create).toHaveBeenCalledWith({ url: "chrome-extension://test/dashboard.html#settings-overlay" });
});

it("opens the privacy settings hash requested by the popup", async () => {
  const { chrome, popup } = await startBackground();
  const { tabs } = dashboardMocks(chrome);
  expect(await popup({ type: "open-dashboard", settings: "privacy" })).toEqual({ ok: true });
  expect(tabs.create).toHaveBeenCalledWith({ url: "chrome-extension://test/dashboard.html#settings/privacy" });
});

it("saves popup settings centrally and keeps dashboard and overlay views in sync", async () => {
  const { chrome, data, dashboard, overlayTab, popup } = await startBackground({ settings: aiHttpSettings });
  const first = overlayTab(1, "https://music.example.test/first");
  const second = overlayTab(2, "https://music.example.test/second");
  const different = overlayTab(3, "https://other.example.test/");
  chrome.tabs.get.mockResolvedValue({ url: "https://music.example.test/first" });
  expect(await popup({ type: "popup-overlay", scope: "tab", tabId: 1, visible: false })).toEqual({ ok: true });
  expect(await popup({ type: "popup-state", tabId: 1 })).toMatchObject({ tabHidden: true });
  expect(await popup({ type: "popup-state", tabId: 2 })).toMatchObject({ tabHidden: false });
  expect(await popup({ type: "popup-overlay", scope: "tab", tabId: 1, visible: true })).toEqual({ ok: true });
  expect(await popup({ type: "popup-overlay", scope: "site", tabId: 1, host: "music.example.test", visible: false })).toEqual({ ok: true });
  await vi.waitFor(() => {
    expect(first.latestState()).toMatchObject({ siteHidden: true, tabHidden: false });
    expect(second.latestState()).toMatchObject({ siteHidden: true, tabHidden: false });
    expect(different.latestState()).toMatchObject({ siteHidden: false, tabHidden: false });
  });
  const quick = { overlayEnabled: false, playbackTarget: "panel", autoImport: false, shareByDefault: false, aiTaggingEnabled: false } as const;
  for (const [key, value] of Object.entries(quick)) {
    if (key === "autoImport") {
      expect(await popup({ type: "consent-update", global: "share", autoImport: false, allSites: false })).toEqual({ ok: true });
    } else expect(await popup({ type: "settings-update", settings: { [key]: value } })).toEqual({ ok: true });
  }
  expect(data.settings).toMatchObject({ ...quick, ai: aiHttpSettings.ai });
  const state = await popup({ type: "popup-state", tabId: 1 });
  expect(state).toMatchObject({ settings: { ...quick, aiConfigured: true, overlayHiddenSites: ["music.example.test"] } });
  if (state.ok && "settings" in state) expect(state.settings).not.toHaveProperty("ai");
  await vi.waitFor(() => {
    for (const tab of [first, second, different]) {
      expect(tab.latestState()).toMatchObject({ state: { overlayEnabled: false } });
    }
  });
  expect(await dashboard({ type: "overlay-unhide", scope: "site", host: "music.example.test" })).toEqual({ ok: true });
  expect(await dashboard({ type: "settings-update", settings: { overlayEnabled: true } })).toEqual({ ok: true });
  expect(await dashboard({ type: "consent-update", global: "share", autoImport: true, allSites: false })).toEqual({ ok: true });
  expect(await dashboard({ type: "consent-update", global: "share", autoImport: true, allSites: false })).toEqual({ ok: true });
  expect(await popup({ type: "popup-state", tabId: 1 })).toMatchObject({
    settings: { overlayHiddenSites: [], overlayEnabled: true, autoImport: true, aiTaggingEnabled: false },
  });
});

it("rejects scoped popup toggles when the site is unknown or has changed", async () => {
  const { chrome, data, popup } = await startBackground();
  chrome.tabs.get.mockResolvedValue({ url: "chrome://extensions/" });
  const siteRequest = { type: "popup-overlay", scope: "site", tabId: 1, host: "example.test", visible: false } as const;
  expect(await popup({ type: "popup-overlay", scope: "tab", tabId: 1, visible: false })).toMatchObject({ ok: false });
  expect(await popup(siteRequest)).toMatchObject({ ok: false });
  chrome.tabs.get.mockResolvedValue({ url: "https://different.example.test/" });
  expect(await popup(siteRequest)).toMatchObject({ ok: false, error: expect.stringContaining("変わりました") });
  expect(await popup({ type: "popup-state", tabId: 1 })).toMatchObject({ tabHidden: false });
  expect(data.settings?.overlayHiddenSites ?? []).toEqual([]);
});

it("shares audio settings across commands, views, shortcuts and background restarts", async () => {
  const { chrome, data, popup, overlayTab } = await startBackground();
  const overlay = overlayTab();
  const panel = {
    name: "player-panel", sender: { id: "test", url: chrome.runtime.getURL("player.html") },
    onMessage: event<[PanelInbound]>(), onDisconnect: event(), postMessage: vi.fn<(message: PanelOutbound) => void>(),
  };
  chrome.runtime.onConnect.emit(panel);
  panel.onMessage.emit({ type: "panel-ready" });
  const read = () => popup({ type: "popup-state" });
  expect(await read()).toMatchObject({ state: { volume: 80, muted: false } });
  for (const value of [-1, 101, NaN, Infinity, undefined]) {
    expect(await popup({ type: "player-command", cmd: "volume", value })).toMatchObject({ ok: false });
  }
  expect(await read()).toMatchObject({ state: { volume: 80, muted: false } });
  expect(await popup({ type: "player-command", cmd: "volume", value: 0 })).toEqual({ ok: true });
  chrome.commands.onCommand.emit("volume-down");
  expect(await read()).toMatchObject({ state: { volume: 0 } });
  panel.onMessage.emit({ type: "panel-command", cmd: "volume", value: 100 });
  chrome.commands.onCommand.emit("volume-up");
  expect(await read()).toMatchObject({ state: { volume: 100 } });
  overlay.onMessage.emit({ type: "cmd", cmd: "mute" });
  chrome.commands.onCommand.emit("volume-down");
  expect(await read()).toMatchObject({ state: { volume: 95, muted: true } });
  await vi.waitFor(() => {
    expect(overlay.latestState()).toMatchObject({ state: { volume: 95, muted: true } });
    expect(panel.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "state", state: expect.objectContaining({ volume: 95, muted: true }),
    }));
  });
  expect(data.settings).toMatchObject({ volume: 95, muted: true });
  vi.resetModules();
  const restarted = await startBackground(data);
  expect(await restarted.popup({ type: "popup-state" })).toMatchObject({ state: { volume: 95, muted: true } });
  expect(await restarted.popup({ type: "player-command", cmd: "mute" })).toEqual({ ok: true });
  expect(await restarted.popup({ type: "popup-state" })).toMatchObject({ state: { volume: 95, muted: false } });
});

it("routes playback and active-tab shortcuts through the existing player and overlay state", async () => {
  const { chrome, data, popup, overlayTab } = await startBackground({ library: [{ ...libraryEntry, liked: true }, {
    ...libraryEntry, liked: true, track: { id: "second fixture", title: "Second fixture", artist: "Artist", tags: [] },
  }] });
  const active = { id: 1, url: "https://example.test/" } as chrome.tabs.Tab;
  const tab = overlayTab(1, active.url);
  const other = overlayTab(2, active.url);
  const command = async (name: string, invokedTab?: chrome.tabs.Tab) => {
    chrome.commands.onCommand.emit(name, invokedTab);
    await popup({ type: "popup-state" });
  };
  await command("playback-toggle");
  expect(data.player).toMatchObject({ source: "mix", queueIndex: 0 });
  expect(chrome.tabs.create).toHaveBeenCalledOnce();
  expect(await popup({ type: "player-command", cmd: "like" })).toEqual({ ok: true });
  const current = data.player?.queue[0];
  expect(data.library?.find(entry => entry.track.id === current?.id)?.liked).toBe(false);
  await command("playback-next");
  expect(data.player?.queueIndex).toBe(1);
  await command("playback-prev");
  expect(data.player?.queueIndex).toBe(0);
  await command("toggle-overlay", active);
  expect(tab.latestState()).toMatchObject({ tabHidden: true });
  expect(other.latestState()).toMatchObject({ tabHidden: false });
  chrome.tabs.query.mockResolvedValue([{ id: active.id }]);
  await command("toggle-overlay");
  expect(chrome.tabs.query).toHaveBeenCalledWith({ active: true, lastFocusedWindow: true });
  expect(tab.latestState()).toMatchObject({ tabHidden: false });
});

it("migrates all legacy sharing flags to false once and retains later explicit selections", async () => {
  const disliked = { ...libraryEntry, disliked: true, track: { ...youtubeTrack, id: "yt:dummyVid002", youtubeId: "dummyVid002" } };
  const first = await startBackground({ migrations: undefined, settings: { ...defaultSettings, shareByDefault: true }, library: [{ ...libraryEntry, shared: true }, { ...disliked, shared: true }] });
  expect(first.data.migrations).toEqual({ anonShareV2: true });
  expect(first.data.library?.map(entry => entry.shared)).toEqual([false, false]);
  expect(first.data.settings?.shareByDefault).toBe(false);
  expect(await first.dashboard({ type: "settings-update", settings: { shareByDefault: false } })).toEqual({ ok: true });
  expect(await first.dashboard({ type: "library-update", trackId: youtubeTrack.id, patch: { shared: true } })).toEqual({ ok: true });
  vi.clearAllTimers();
  vi.resetModules();
  const second = await startBackground(first.data);
  expect(second.data.library?.map(entry => entry.shared)).toEqual([true, false]);
  expect(second.data.settings?.shareByDefault).toBe(false);
  expect(second.chrome.storage.local.set.mock.calls.filter(([patch]) => patch.migrations)).toHaveLength(0);
});

it("anonymizes cached and incoming peer names and cached recommendation reasons", async () => {
  const oldPeer = { id: "dummy-peer", name: "Old Display Name", profile: tasteProfile([libraryEntry]), tracks: [{ track: youtubeTrack, rating: 1 }], lastSeen: Date.now(), nearby: true };
  const { chrome, data } = await startBackground({ migrations: undefined, peersProtocol: PROTOCOL_VERSION, peers: { [oldPeer.id]: oldPeer }, recommendations: [{ track: youtubeTrack, score: 1, likedBy: 1, reasons: ["Old Display Name"] }] });
  expect(data.peers?.[oldPeer.id].name).toBe("");
  expect(JSON.stringify(data.recommendations)).not.toContain("Old Display Name");
  chrome.runtime.onMessage.emit({ target: "background", type: "peer-hello", id: "another-peer", name: "Ignored Name", profile: oldPeer.profile, rev: 1, count: 1 } as OffscreenEvent,
    { id: "test", url: chrome.runtime.getURL("offscreen.html") }, () => {});
  await vi.waitFor(() => expect(data.peers?.["another-peer"]?.name).toBe(""));
  expect(JSON.stringify(data.peers)).not.toContain("Ignored Name");
});

it("persists friend initialization errors and recovery for the dashboard", async () => {
  const { chrome, data } = await startBackground();
  const sender = { id: "test", url: chrome.runtime.getURL("offscreen.html") };
  chrome.runtime.onMessage.emit({ target: "background", type: "friend-status", status: "error" }, sender, () => {});
  await vi.waitFor(() => expect(data.friendStatus).toBe("error"));
  chrome.runtime.onMessage.emit({ target: "background", type: "friend-status", status: "unavailable" }, sender, () => {});
  await vi.waitFor(() => expect(data.friendStatus).toBe("unavailable"));
  chrome.runtime.onMessage.emit({ target: "background", type: "friend-status", status: "ready" }, sender, () => {});
  await vi.waitFor(() => expect(data.friendStatus).toBe("ready"));
});

it("stores only a validated public DID from the offscreen identity event", async () => {
  const identity = await createDidIdentity();
  const { chrome, data } = await startBackground();
  const sender = { id: "test", url: chrome.runtime.getURL("offscreen.html") };
  chrome.runtime.onMessage.emit({ target: "background", type: "offscreen-identity", did: "invalid" }, sender, () => {});
  chrome.runtime.onMessage.emit({ target: "background", type: "offscreen-identity", did: {} } as OffscreenEvent, sender, () => {});
  await vi.advanceTimersByTimeAsync(1);
  expect(data.did).toBeUndefined();
  chrome.storage.local.set.mockClear();
  chrome.runtime.onMessage.emit({ target: "background", type: "offscreen-identity", ...identity }, sender, () => {});
  await vi.waitFor(() => expect(data.did).toBe(identity.did));
  expect(chrome.storage.local.set).toHaveBeenCalledWith({ did: identity.did });
  expect(chrome.storage.local.set.mock.calls.find(([patch]) => patch.did)?.[0]).toEqual({ did: identity.did });
});

it("removes a legacy persistent routing ID and publishes with a session token and no display name", async () => {
  const session = { nodeId: "session-dummy" };
  const { chrome, data } = await startBackground({ nodeId: "legacy-dummy" }, {}, session);
  expect(data.nodeId).toBeUndefined();
  const publish = chrome.runtime.sendMessage.mock.calls.map(([message]) => message).find(message => message.type === "publish");
  expect(publish.nodeId).toBe("session-dummy");
  expect(publish).not.toHaveProperty("name");
  expect(publish).not.toHaveProperty("did");
});

it("publishes friend visibility separately and keeps the GLOBAL payload anonymous", async () => {
  const { did } = await createDidIdentity();
  const friendState = emptyFriendState();
  friendState.friends.push({ did, name: "Fixture friend", addedAt: 1, online: false });
  const { chrome, dashboard } = await startBackground({
    did, friendState, library: [{ ...libraryEntry, shared: true, liked: true }],
    settings: { ...defaultSettings, displayName: "テスト表示名" },
  });
  await vi.waitFor(() => expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
    type: "friend-publish", tracks: [expect.objectContaining({ liked: true, plays: 0 })],
  })));
  expect(await dashboard({ type: "library-update", trackId: youtubeTrack.id, patch: { friendHidden: true } })).toEqual({ ok: true });
  await vi.waitFor(() => expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "friend-publish", tracks: [] })));
  const globalPublishes = chrome.runtime.sendMessage.mock.calls.map(([message]) => message).filter(message => message.type === "publish");
  expect(globalPublishes).toHaveLength(1);
  expect(globalPublishes[0].tracks).toHaveLength(1);
  expect(JSON.stringify(globalPublishes)).not.toContain(did);
  expect(JSON.stringify(globalPublishes)).not.toContain("テスト表示名");
});

it("leaves a private AI song out of GLOBAL tracks and taste profile and the ordinary friend publication", async () => {
  const { did } = await createDidIdentity();
  const friendState = emptyFriendState();
  friendState.friends.push({ did, name: "試験フレンド", addedAt: 1, online: false });
  const part = "0".repeat(64);
  const first = { ...libraryEntry, listenerTags: youtubeTrack.tags, shared: true, liked: true };
  const track = aiSongTrack({ id: `ai:${part}`, partId: `f:${part}`, title: "非公開の試験曲",
    prompt: "試験データ", model: "dummy-music", mime: "audio/mpeg", bytes: 10, createdAt: 1, updatedAt: 1, visibility: "private" });
  const { chrome } = await startBackground({ friendState, library: [
    first, { ...first, track: { ...track, tags: ["metal"], youtubeId: first.track.youtubeId } },
  ] });
  await vi.waitFor(() => expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "friend-publish" })));
  const messages = chrome.runtime.sendMessage.mock.calls.map(([message]) => message);
  expect(messages.find(message => message.type === "publish")).toMatchObject({ profile: tasteProfile([first]), tracks: [
    { track: expect.objectContaining({ id: first.track.id }) },
  ] });
  expect(messages.find(message => message.type === "friend-publish")?.tracks).toHaveLength(1);
  expect(JSON.stringify(messages)).not.toContain(track.title);
});

it("composes through the dashboard and serves AI song context exclusively to the offscreen document", async () => {
  const ai = { ...defaultAiSettings, mode: "http" as const, baseUrl: "http://localhost:6478/v1", model: "dummy-music" };
  const { chrome } = await startBackground({ settings: { ...defaultSettings, ai: migrateAiSettings(ai) } });
  const hash = "0".repeat(64);
  const song: AiSong = { id: `ai:${hash}`, partId: `f:${hash}`, title: "試験曲", prompt: "試験の音楽",
    model: ai.model, bytes: 12, mime: "audio/wav", createdAt: 1, updatedAt: 1, visibility: "private" };
  chrome.runtime.sendMessage.mockImplementation(async message => message.type === "ai-song-compose" ? { ok: true, song } : { ok: true });
  const dashboardSender = { id: "test", url: chrome.runtime.getURL("dashboard.html") };
  const compose: AiSongDashboardRequest = { target: "background", type: "ai-song-compose", model: ai.model, prompt: song.prompt };
  const composed = await new Promise(resolve => chrome.runtime.onMessage.emit(compose, dashboardSender, resolve));
  expect(composed).toEqual({ ok: true, song });
  const read: AiSongContextRequest = { target: "background", type: "ai-song-context", scope: "song", id: song.id };
  const untrusted = vi.fn();
  chrome.runtime.onMessage.emit(read, dashboardSender, untrusted);
  expect(untrusted).not.toHaveBeenCalled();
  const received = await new Promise(resolve => chrome.runtime.onMessage.emit(read,
    { id: "test", url: chrome.runtime.getURL("offscreen.html") }, resolve));
  expect(received).toEqual({ ok: true, song });
});

it("publishes only explicit eligible opt-ins, updates a rename, and revokes with GLOBAL consent off", async () => {
  const makeSong = (key: string): AiSong => ({ id: `ai:${key.repeat(64)}`, partId: `f:${key.repeat(64)}`,
    title: "試験曲", prompt: "試験プロンプト", model: "dummy-music", bytes: 12, mime: "audio/wav",
    createdAt: 1, updatedAt: 1, visibility: "private" });
  const song = makeSong("a");
  const oversized = { ...makeSong("b"), bytes: MAX_GLOBAL_AI_SONG_BYTES + 1 };
  const received = makeSong("c");
  const { did } = await createDidIdentity();
  received.source = { did, id: received.id, name: "試験フレンド" };
  const { chrome, data, dashboard } = await startBackground({
    aiSongs: { items: Object.fromEntries([song, oversized, received].map(item => [item.id, item])), deleted: {} },
  });
  const sender = { id: "test", url: chrome.runtime.getURL("dashboard.html") };
  const request = (message: WithoutTarget<AiSongDashboardRequest>) => new Promise(resolve =>
    chrome.runtime.onMessage.emit({ ...message, target: "background" }, sender, resolve));
  const share = (id: string, globalShare: boolean) => request({ type: "ai-song-global-share", id, globalShare });
  const publish = () => chrome.runtime.sendMessage.mock.calls.map(([message]) => message).reverse().find(message => message.type === "publish");
  expect(publish()?.globalAiSongs).toEqual([]);
  expect(await share(oversized.id, true)).toMatchObject({ ok: false });
  expect(await share(received.id, true)).toMatchObject({ ok: false });
  expect(await share(song.id, true)).toEqual({ ok: true });
  expect(data.aiSongs?.items[song.id]).toMatchObject({ globalShare: true, visibility: "private" });
  expect(publish()).toMatchObject({ tracks: [], globalAiSongs: [{ id: song.id, title: song.title, globalShare: true }] });
  expect(JSON.stringify(publish())).not.toMatch(/試験プロンプト|dummy-music|試験フレンド/);
  expect(await request({ type: "ai-song-rename", id: song.id, title: "変更した曲名" })).toEqual({ ok: true });
  expect(publish()?.globalAiSongs[0].title).toBe("変更した曲名");
  expect(await dashboard({ type: "consent-update", global: "receive", autoImport: true, allSites: false })).toEqual({ ok: true });
  expect(publish()).toMatchObject({ global: "receive", tracks: [] });
  expect(publish()?.globalAiSongs).toBeUndefined();
  expect(await share(song.id, false)).toEqual({ ok: true });
  expect(data.aiSongs?.items[song.id].globalShare).toBeUndefined();
  expect(await share(song.id, true)).toMatchObject({ ok: false });
});

it("previews only on click without persisting remote metadata, playback, or vault entries", async () => {
  const session: Record<string, unknown> = {};
  const { chrome, data, dashboard, popup } = await startBackground({ library: [libraryEntry] }, {}, session);
  const offer: GlobalAiOffer = { peer: "peer1", gid: `g:${"A".repeat(22)}`, title: "試聴だけの曲", mime: "audio/mpeg", bytes: 3, durationSec: 20 };
  const offscreen = { id: "test", url: chrome.runtime.getURL("offscreen.html") };
  const sender = { id: "test", url: chrome.runtime.getURL("dashboard.html") };
  const request = (type: "global-ai-preview" | "global-ai-hide") => new Promise(resolve =>
    chrome.runtime.onMessage.emit({ target: "background", type, peer: offer.peer, gid: offer.gid }, sender, resolve));
  const vaultSnapshot = () => new Promise<unknown>(resolve =>
    chrome.runtime.onMessage.emit({ target: "background", type: "vault-snapshot" }, offscreen,
      result => resolve("state" in result ? result.state : undefined)));
  const beforeVault = await vaultSnapshot();
  expect(beforeVault).toBeDefined();
  const before = structuredClone(data);
  const port = { name: "global-ai-catalog", sender, onDisconnect: event(), postMessage: vi.fn() };
  chrome.runtime.onConnect.emit(port);
  chrome.storage.local.set.mockClear();
  chrome.runtime.onMessage.emit({ target: "background", type: "global-ai-catalog", nodeId: "self", songs: [offer] }, offscreen, vi.fn());
  await popup({ type: "popup-state" });
  expect(port.postMessage).toHaveBeenLastCalledWith({ type: "global-ai-catalog", songs: [offer] });
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "global-ai-audio" }));
  const fetchAudio = deferred<{ ok: true }>();
  chrome.runtime.sendMessage.mockImplementation(async message =>
    message.type === "global-ai-audio" && message.cmd === "load" ? fetchAudio.promise : { ok: true });
  const operation = request("global-ai-preview");
  const load = await vi.waitFor(() => {
    const message = chrome.runtime.sendMessage.mock.calls.map(([item]) => item).find(item => item.type === "global-ai-audio" && item.cmd === "load");
    expect(message).toMatchObject({ peer: offer.peer, gid: offer.gid });
    return message;
  });
  expect(await popup({ type: "popup-state" })).toMatchObject({ state: { preview: { title: offer.title, loading: true } } });
  fetchAudio.resolve({ ok: true });
  expect(await operation).toEqual({ ok: true });
  chrome.runtime.onMessage.emit({ target: "background", type: "global-ai-audio-event", token: load.token,
    event: "state", playing: true, ended: false, position: 4, duration: 20 }, offscreen, vi.fn());
  expect(await popup({ type: "player-command", cmd: "like" })).toEqual({ ok: true });
  expect(await popup({ type: "sleep-timer", value: "track-end" })).toEqual({ ok: true });
  expect(await popup({ type: "popup-state" })).toMatchObject({ state: { sleepTimer: { trackEnd: true } } });
  chrome.runtime.onMessage.emit({ target: "background", type: "global-ai-audio-event", token: load.token,
    event: "state", playing: false, ended: true, position: 20, duration: 20 }, offscreen, vi.fn());
  const result = await popup({ type: "popup-state" });
  expect(result).not.toMatchObject({ state: { preview: expect.anything() } });
  expect(result).not.toMatchObject({ state: { sleepTimer: expect.anything() } });
  expect(data).toEqual(before);
  expect(chrome.storage.local.set).not.toHaveBeenCalled();
  expect(session).not.toHaveProperty("nowPlayingEventIds");
  expect(await vaultSnapshot()).toEqual(beforeVault);
  expect(await request("global-ai-hide")).toEqual({ ok: true });
  expect(port.postMessage).toHaveBeenLastCalledWith({ type: "global-ai-catalog", songs: [] });
  expect(await request("global-ai-preview")).toMatchObject({ ok: false });
  expect(await dashboard({ type: "consent-update", global: "off", autoImport: true, allSites: false })).toEqual({ ok: true });
  expect(port.postMessage).toHaveBeenLastCalledWith({ type: "global-ai-catalog", songs: [] });
});

it("plays a track from a saved friend library without adding it before playback", async () => {
  const { did } = await createDidIdentity();
  const state = emptyFriendState();
  state.friends.push({ did, name: "テスト友人", addedAt: 1, online: false });
  state.libraries[did] = { rev: 1, receivedAt: 1, tracks: [{ track: youtubeTrack, liked: true, plays: 2 }] };
  const { chrome, data, dashboard } = await startBackground({ friendState: state });
  const create = vi.fn().mockResolvedValue({ id: 17 });
  Object.assign(chrome.tabs, { create });
  expect(await dashboard({ type: "friend-play", did, trackId: youtubeTrack.id })).toEqual({ ok: true });
  expect(create).toHaveBeenCalledWith({ url: `https://www.youtube.com/watch?v=${youtubeTrack.youtubeId}`, active: false, pinned: true });
  expect(data.player).toEqual({ source: "friend", queue: [youtubeTrack], queueIndex: 0 });
  expect(data.library ?? []).toHaveLength(0);
});

it("starts and stops a radio from the dashboard and ends it when another source replaces the player", async () => {
  const radioEntries = Array.from({ length: 6 }, (_, index): LibraryEntry => ({ ...libraryEntry,
    track: { ...youtubeTrack, id: `yt:dummyRad00${index}`, youtubeId: `dummyRad00${index}`, title: `Track ${index}`, artist: `Artist ${index}` } }));
  const { did } = await createDidIdentity();
  const state = emptyFriendState();
  state.friends.push({ did, name: "dummy", addedAt: 1, online: false });
  state.libraries[did] = { rev: 1, receivedAt: 1, tracks: [{ track: youtubeTrack, liked: true, plays: 2 }] };
  const radio = await startBackground({ library: radioEntries, friendState: state });
  Object.assign(radio.chrome.tabs, { create: vi.fn().mockResolvedValue({ id: 17 }) });
  expect(await radio.dashboard({ type: "radio-start", seed: { kind: "taste" } })).toEqual({ ok: true });
  expect(radio.data.player!).toMatchObject({ source: "radio", queueIndex: 0 });
  expect(radio.data.player!.queue).toHaveLength(7);
  expect(radio.data.radio).toMatchObject({ seed: { kind: "taste" }, history: [expect.any(Array)] });
  expect(await radio.popup({ type: "popup-state" })).toMatchObject({ state: { radio: { seed: { kind: "taste" } } } });
  expect(await radio.dashboard({ type: "radio-stop" })).toEqual({ ok: true });
  expect(radio.data.player!).toMatchObject({ source: "mix", queueIndex: 0 });
  expect(radio.data.player!.queue).toHaveLength(7);
  expect(radio.data).not.toHaveProperty("radio");
  expect(await radio.dashboard({ type: "radio-start", seed: { kind: "track", track: radioEntries[0].track } })).toEqual({ ok: true });
  expect(radio.data.player!.queue[0]).toEqual(radioEntries[0].track);
  expect(await radio.dashboard({ type: "friend-play", did, trackId: youtubeTrack.id })).toEqual({ ok: true });
  expect(radio.data.player!.source).toBe("friend");
  expect(radio.data).not.toHaveProperty("radio");
});

it("adds received friend tracks from dashboard cards unshared and keeps the manual sharing switch", async () => {
  const friendTrack: Track = { ...youtubeTrack, id: "yt:dummyShr001", youtubeId: "dummyShr001", title: "Friend track", artist: "Friend artist" };
  const ownTrack: Track = { ...youtubeTrack, id: "yt:dummyShr002", youtubeId: "dummyShr002", title: "Own track", artist: "Own artist" };
  const state = emptyFriendState();
  state.friends.push({ did: "did:key:dummy-friend", name: "dummy", addedAt: 1, online: false });
  state.libraries["did:key:dummy-friend"] = { rev: 1, receivedAt: 1, tracks: [{ track: friendTrack, liked: true, plays: 1 }] };
  const { data, dashboard } = await startBackground({ friendState: state });
  expect(data.settings?.shareByDefault).toBe(true);
  expect(await dashboard({ type: "library-add", track: friendTrack, liked: true })).toEqual({ ok: true });
  expect(await dashboard({ type: "library-add", track: ownTrack })).toEqual({ ok: true });
  expect(data.library?.find(entry => entry.track.id === friendTrack.id)).toMatchObject({ liked: true, shared: false });
  expect(data.library?.find(entry => entry.track.id === ownTrack.id)).toMatchObject({ shared: true });
  expect(await dashboard({ type: "library-update", trackId: friendTrack.id, patch: { shared: true } })).toEqual({ ok: true });
  expect(data.library?.find(entry => entry.track.id === friendTrack.id)).toMatchObject({ shared: true });
});

it("adds recommendation cards unshared, removed friends' cards by the default, and follows a disabled default", async () => {
  const recommended: Track = { ...youtubeTrack, id: "yt:dummyShr003", youtubeId: "dummyShr003", title: "Recommended track", artist: "Peer artist" };
  const removedFriendTrack: Track = { ...youtubeTrack, id: "yt:dummyShr004", youtubeId: "dummyShr004", title: "Removed friend track", artist: "Gone artist" };
  const cardTrack: Track = { ...youtubeTrack, id: "yt:dummyShr005", youtubeId: "dummyShr005", title: "Card track", artist: "Card artist" };
  const state = emptyFriendState();
  state.libraries["did:key:dummy-removed"] = { rev: 1, receivedAt: 1, tracks: [{ track: removedFriendTrack, liked: true, plays: 1 }] };
  const { data, dashboard } = await startBackground({ friendState: state, peersProtocol: PROTOCOL_VERSION,
    recommendations: [{ track: recommended, score: 1, likedBy: 1, reasons: [] }] });
  expect(data.recommendations).toHaveLength(1);
  expect(await dashboard({ type: "library-add", track: recommended })).toEqual({ ok: true });
  expect(await dashboard({ type: "library-add", track: removedFriendTrack })).toEqual({ ok: true });
  expect(data.library?.find(entry => entry.track.id === recommended.id)).toMatchObject({ shared: false });
  expect(data.library?.find(entry => entry.track.id === removedFriendTrack.id)).toMatchObject({ shared: true });
  expect(await dashboard({ type: "settings-update", settings: { shareByDefault: false } })).toEqual({ ok: true });
  expect(await dashboard({ type: "library-add", track: cardTrack, liked: true })).toEqual({ ok: true });
  expect(data.library?.find(entry => entry.track.id === cardTrack.id)).toMatchObject({ liked: true, shared: false });
});

it("names the radio, reports it with the queue and lets the popup and side panel stop it", async () => {
  const radioEntries = Array.from({ length: 6 }, (_, index): LibraryEntry => ({ ...libraryEntry,
    track: { ...youtubeTrack, id: `yt:dummyRad10${index}`, youtubeId: `dummyRad10${index}`, title: `Track ${index}`, artist: `Artist ${index}` } }));
  const radio = await startBackground({ library: radioEntries });
  Object.assign(radio.chrome.tabs, { create: vi.fn().mockResolvedValue({ id: 17 }) });
  const fromPage = (page: string, request: { type: "queue-state" | "radio-stop" }) => new Promise<any>(resolve => radio.chrome.runtime.onMessage.emit(
    { target: "background", ...request },{ id: "test", url: radio.chrome.runtime.getURL(page) }, resolve));
  expect(await radio.dashboard({ type: "radio-start", seed: { kind: "artist", artist: "Artist 1" } })).toEqual({ ok: true });
  expect(await radio.popup({ type: "popup-state" })).toMatchObject({ state: { sourceName: "Artist 1 のラジオ" } });
  expect(await fromPage("player.html", { type: "queue-state" })).toMatchObject({ ok: true, radio: { seed: { kind: "artist", artist: "Artist 1" } } });
  expect(await radio.popup({ type: "radio-stop" })).toEqual({ ok: true });
  expect(radio.data).not.toHaveProperty("radio");
  expect(await fromPage("player.html", { type: "queue-state" })).not.toHaveProperty("radio");
  expect(await radio.dashboard({ type: "radio-start", seed: { kind: "taste" } })).toEqual({ ok: true });
  expect(await fromPage("player.html", { type: "radio-stop" })).toEqual({ ok: true });
  expect(radio.data.player!.source).toBe("mix");
  expect(radio.data).not.toHaveProperty("radio");
});

it("rejects a radio while following a listen-together host", async () => {
  const radioEntries = Array.from({ length: 6 }, (_, index): LibraryEntry => ({ ...libraryEntry,
    track: { ...youtubeTrack, id: `yt:dummyRad00${index}`, youtubeId: `dummyRad00${index}`, title: `Track ${index}`, artist: `Artist ${index}` } }));
  const { data, dashboard } = await startBackground({ library: radioEntries }, {}, { listenTogether: {
    role: "member", status: "synced", selfDid: "did:key:dummy-self", hostDid: "did:key:dummy-host", members: [] } });
  expect(await dashboard({ type: "radio-start", seed: { kind: "taste" } })).toMatchObject({ ok: false, errorCode: "listenHostOnly" });
  expect(data).not.toHaveProperty("radio");
  expect(data.player?.source ?? "mix").not.toBe("radio");
});

it("saves, renames, starts and deletes radio stations from the dashboard only", async () => {
  const radioEntries = Array.from({ length: 6 }, (_, index): LibraryEntry => ({ ...libraryEntry,
    track: { ...youtubeTrack, id: `yt:dummySta00${index}`, youtubeId: `dummySta00${index}`, title: `Track ${index}`, artist: `Artist ${index}` } }));
  const radio = await startBackground({ library: radioEntries });
  Object.assign(radio.chrome.tabs, { create: vi.fn().mockResolvedValue({ id: 17 }) });
  const saved = await radio.dashboard({ type: "radio-station-save", name: " Artist 1 のラジオ ", seed: { kind: "artist", artist: "Artist 1" } }) as RadioStationResult;
  expect(saved).toEqual({ ok: true, id: expect.any(String) });
  expect(radio.data.radioStationsV1!.items[saved.id]).toMatchObject({ name: "Artist 1 のラジオ", seed: { kind: "artist", artist: "Artist 1" } });
  // The same starting point is not saved twice; the reply names the station already saved.
  expect(await radio.dashboard({ type: "radio-station-save", name: "別名", seed: { kind: "artist", artist: " artist 1 " } }))
    .toEqual({ ok: true, id: saved.id, existing: true, stationName: "Artist 1 のラジオ" });
  expect(Object.keys(radio.data.radioStationsV1!.items)).toHaveLength(1);
  expect(await radio.dashboard({ type: "radio-station-save", name: "   ", seed: { kind: "taste" } })).toMatchObject({ ok: false, errorCode: "radioStationNameInvalid" });
  // A default name built from a long title is cut to 80 characters instead of failing.
  const longTrack = { ...radioEntries[2].track, title: "長".repeat(200) };
  const long = await radio.dashboard({ type: "radio-station-save", name: `${longTrack.title} のラジオ`, seed: { kind: "track", track: longTrack } }) as RadioStationResult;
  expect(long).toEqual({ ok: true, id: expect.any(String) });
  expect(radio.data.radioStationsV1!.items[long.id].name).toBe("長".repeat(80));
  // A name the listener types when renaming is still checked as written.
  expect(await radio.dashboard({ type: "radio-station-rename", id: long.id, name: "x".repeat(81) })).toMatchObject({ ok: false, errorCode: "radioStationNameInvalid" });
  expect(await radio.dashboard({ type: "radio-station-delete", id: long.id })).toMatchObject({ ok: true });
  expect(await radio.dashboard({ type: "radio-station-save", name: "dummy", seed: { kind: "dummy-kind" } as never })).toMatchObject({ ok: false, errorCode: "radioInvalidSeed" });
  expect(await radio.dashboard({ type: "radio-station-rename", id: saved.id, name: "いつもの" })).toEqual({ ok: true, id: saved.id });
  expect(radio.data.radioStationsV1!.items[saved.id].name).toBe("いつもの");
  expect(await radio.dashboard({ type: "radio-station-start", id: saved.id })).toEqual({ ok: true, id: saved.id });
  expect(radio.data.player!).toMatchObject({ source: "radio" });
  expect(radio.data.radio).toMatchObject({ seed: { kind: "artist", artist: "Artist 1" }, history: [expect.any(Array)] });
  // Only the name and the starting point are stored; the radio's history and queue stay out of the station.
  expect(Object.keys(radio.data.radioStationsV1!.items[saved.id]).sort()).toEqual(["createdAt", "id", "name", "seed", "updatedAt"]);
  const untrusted = vi.fn();
  radio.chrome.runtime.onMessage.emit({ target: "background", type: "radio-station-delete", id: saved.id },
    { id: "test", url: radio.chrome.runtime.getURL("popup.html") }, untrusted);
  radio.chrome.runtime.onMessage.emit({ target: "background", type: "radio-station-start", id: saved.id },
    { id: "test", url: radio.chrome.runtime.getURL("player.html") }, untrusted);
  await Promise.resolve();
  expect(untrusted).not.toHaveBeenCalled();
  expect(radio.data.radioStationsV1!.items[saved.id]).toBeDefined();
  expect(await radio.dashboard({ type: "radio-station-delete", id: saved.id })).toEqual({ ok: true, id: saved.id });
  expect(radio.data.radioStationsV1!.items).toEqual({});
  expect(radio.data.radioStationsV1!.deleted[saved.id]).toEqual(expect.any(Number));
  expect(await radio.dashboard({ type: "radio-station-start", id: saved.id })).toMatchObject({ ok: false, errorCode: "radioStationNotFound" });
});

it("keeps radio stations from a newer version listed but refuses to start them, and keeps the listen-together rule", async () => {
  const radioEntries = Array.from({ length: 6 }, (_, index): LibraryEntry => ({ ...libraryEntry,
    track: { ...youtubeTrack, id: `yt:dummySta10${index}`, youtubeId: `dummySta10${index}`, title: `Track ${index}`, artist: `Artist ${index}` } }));
  const radioStationsV1 = { prunedBefore: 0, deleted: {}, items: {
    "dummy-future": { id: "dummy-future", name: "未来の局", seed: { kind: "dummyFuture", value: 1 }, createdAt: 1, updatedAt: 1 },
    "dummy-taste": { id: "dummy-taste", name: "あなた向け", seed: { kind: "taste" }, createdAt: 2, updatedAt: 2 },
  } } as unknown as RadioStationStore;
  const { data, dashboard } = await startBackground({ library: radioEntries, radioStationsV1 }, {}, { listenTogether: {
    role: "member", status: "synced", selfDid: "did:key:dummy-self", hostDid: "did:key:dummy-host", members: [] } });
  expect(await dashboard({ type: "radio-station-start", id: "dummy-future" })).toMatchObject({ ok: false, errorCode: "radioStationUnsupported" });
  expect(await dashboard({ type: "radio-station-start", id: "dummy-taste" })).toMatchObject({ ok: false, errorCode: "listenHostOnly" });
  expect(data).not.toHaveProperty("radio");
  expect(await dashboard({ type: "radio-station-rename", id: "dummy-future", name: "改名" })).toMatchObject({ ok: true });
  expect(data.radioStationsV1!.items["dummy-future"]).toMatchObject({ name: "改名", seed: { kind: "dummyFuture", value: 1 } });
});

it("refuses a 51st radio station", async () => {
  const items = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`dummy-${index}`,
    { id: `dummy-${index}`, name: `局 ${index}`, seed: { kind: "artist", artist: `Artist ${index}` }, createdAt: 1, updatedAt: 1 }]));
  const { data, dashboard } = await startBackground({ radioStationsV1: { prunedBefore: 0, deleted: {}, items } as RadioStationStore });
  expect(await dashboard({ type: "radio-station-save", name: "dummy", seed: { kind: "taste" } })).toMatchObject({ ok: false, errorCode: "radioStationLimit" });
  expect(Object.keys(data.radioStationsV1!.items)).toHaveLength(50);
});

it("rejects a radio without enough tracks", async () => {
  const { data, dashboard } = await startBackground({ library: [libraryEntry] });
  expect(await dashboard({ type: "radio-start", seed: { kind: "taste" } })).toMatchObject({ ok: false, errorCode: "radioNotEnoughTracks" });
  expect(data).not.toHaveProperty("radio");
  expect(data.player?.source ?? "mix").toBe("mix");
});

it("clears local and session stores and returns to onboarding without restarting communication", async () => {
  const databases = new Set(["tc-jukebox-parts", "fixture-database"]);
  vi.stubGlobal("indexedDB", {
    databases: async () => [...databases].map(name => ({ name })),
    deleteDatabase(name: string) {
      const request = {} as IDBOpenDBRequest;
      queueMicrotask(() => { databases.delete(name); request.onsuccess?.({} as Event); });
      return request;
    },
  });
  const session: Record<string, unknown> = { staleSession: "fixture" };
  const first = await startBackground({ library: [libraryEntry] }, {}, session);
  first.chrome.runtime.sendMessage.mockClear();
  expect(await first.dashboard({ type: "clear-data" })).toEqual({ ok: true });
  // Only the restarted listening log remains.
  expect(first.data).toEqual({ listeningLogMeta: { version: 1, startedAt: expect.any(Number), months: [] } });
  expect(session).toEqual({});
  expect(databases.size).toBe(0);
  expect(first.chrome.storage.local.clear).toHaveBeenCalledOnce();
  expect(first.chrome.storage.session.clear).toHaveBeenCalledOnce();
  expect(first.chrome.offscreen.closeDocument).toHaveBeenCalledOnce();
  expect(first.chrome.runtime.sendMessage.mock.calls.map(([message]) => message.type)).toEqual(["friend-clear"]);
  expect(first.chrome.tabs.create).toHaveBeenCalledWith({ url: "chrome-extension://test/dashboard.html#welcome" });
});

it("discards high-score saves queued behind data erasure and rejects the erased session afterwards", async () => {
  const { chrome, data, dashboard } = await startBackground({ beatLockHighScore: 50 });
  const initial = await dashboard({ type: "beat-lock-high-score" }) as { ok: true; score: number; generation: string };
  expect(initial).toMatchObject({ ok: true, score: 50 });
  const erase = deferred<void>();
  const clear = chrome.storage.local.clear.getMockImplementation()!;
  chrome.storage.local.clear.mockImplementationOnce(async () => { await erase.promise; await clear(); });
  const clearing = dashboard({ type: "clear-data" });
  await vi.waitFor(() => expect(chrome.storage.local.clear).toHaveBeenCalledOnce());
  const queued = dashboard({ type: "beat-lock-save-high-score", score: 100, generation: initial.generation });
  erase.resolve();
  expect(await clearing).toEqual({ ok: true });
  expect(await queued).toEqual({ ok: true });
  expect(data).not.toHaveProperty("beatLockHighScore");
  expect(await dashboard({ type: "beat-lock-save-high-score", score: 200, generation: initial.generation })).toEqual({ ok: true });
  expect(data).not.toHaveProperty("beatLockHighScore");
  const current = await dashboard({ type: "beat-lock-high-score" }) as typeof initial;
  expect(current).toMatchObject({ ok: true, score: 0 });
  expect(current.generation).not.toBe(initial.generation);
  expect(await dashboard({ type: "beat-lock-save-high-score", score: 25, generation: current.generation })).toEqual({ ok: true });
  expect(data.beatLockHighScore).toBe(25);
});

it("discards out-of-range stored high scores and serializes bounded maximum updates", async () => {
  const { data, dashboard } = await startBackground({ beatLockHighScore: 100_000_000 });
  const initial = await dashboard({ type: "beat-lock-high-score" }) as { ok: true; score: number; generation: string };
  expect(initial.score).toBe(0);
  const save = (score: number) => dashboard({ type: "beat-lock-save-high-score", score, generation: initial.generation });
  await Promise.all([save(200), save(100), save(99_999_999), save(100_000_000), save(-1), save(Infinity)]);
  expect(data.beatLockHighScore).toBe(99_999_999);
  expect(await dashboard({ type: "beat-lock-high-score" })).toMatchObject({ ok: true, score: 99_999_999 });
});

it("retains the high-score generation across worker restarts and invalidates it across erasure", async () => {
  const session: Record<string, unknown> = {};
  const first = await startBackground({ beatLockHighScore: 50 }, {}, session);
  const initial = await first.dashboard({ type: "beat-lock-high-score" }) as { ok: true; generation: string };
  vi.resetModules();
  const restarted = await startBackground(first.data, {}, session);
  expect(await restarted.dashboard({ type: "beat-lock-high-score" })).toMatchObject({ score: 50, generation: initial.generation });
  await restarted.dashboard({ type: "beat-lock-save-high-score", score: 100, generation: initial.generation });
  expect(restarted.data.beatLockHighScore).toBe(100);
  expect(await restarted.dashboard({ type: "clear-data" })).toEqual({ ok: true });
  vi.resetModules();
  const erased = await startBackground({}, {}, session);
  await erased.dashboard({ type: "beat-lock-save-high-score", score: 200, generation: initial.generation });
  expect(erased.data).not.toHaveProperty("beatLockHighScore");
  expect(await erased.dashboard({ type: "beat-lock-high-score" })).toMatchObject({ score: 0 });
});

it("limits lyrics messages to dashboard and side panel and keeps revoked access disabled", async () => {
  const { chrome, data } = await startBackground();
  const invoke = (type: string, extra: Record<string, unknown> = {}) => new Promise<unknown>(resolve => {
    chrome.runtime.onMessage.emit({ target: "background", type, ...extra } as unknown as DashboardRequest,
      { id: "test", url: chrome.runtime.getURL("dashboard.html") }, resolve);
  });
  expect(await invoke("lyrics-state")).toEqual({ enabled: false });
  expect(await invoke("lyrics-consent", { enabled: true, confirmed: true })).toEqual({ ok: true });
  expect(await invoke("lyrics-state")).toEqual({ enabled: true });
  const blocked = vi.fn();
  chrome.runtime.onMessage.emit({ target: "background", type: "lyrics-get" } as unknown as DashboardRequest,
    { id: "test", url: "https://www.youtube.com/", tab: { id: 95 } as chrome.tabs.Tab }, blocked);
  expect(blocked).not.toHaveBeenCalled();
  chrome.permissions.contains.mockResolvedValue(false);
  chrome.permissions.onRemoved.emit({ origins: ["https://lrclib.net/*"] });
  await vi.waitFor(() => expect((data as unknown as { lyricsConsent: { enabled: boolean } }).lyricsConsent.enabled).toBe(false));
  chrome.permissions.contains.mockResolvedValue(true);
  expect(await invoke("lyrics-state")).toEqual({ enabled: false });
});

it("aborts iTunes on erase and discards its late reply and already queued enrichment", async () => {
  const actual = await vi.importActual<typeof import("../src/shared/metadata")>("../src/shared/metadata");
  vi.mocked(enrichKeyless).mockImplementation(actual.enrichKeyless);
  const itunes = deferred<Response>();
  const fetchImpl = vi.fn<typeof fetch>().mockReturnValueOnce(itunes.promise);
  vi.stubGlobal("fetch", fetchImpl);
  const old = { ...libraryEntry, track: { id: "ext:dummy-old", title: "Dummy old", artist: "Dummy artist", tags: [] }, metaCheckedAt: undefined };
  const second = { ...old, addedAt: 2, track: { ...old.track, id: "ext:dummy-second", title: "Dummy second" } };
  const { chrome, data, dashboard, popup } = await startBackground({ library: [old, second] });
  const active = dashboard({ type: "enrich", trackId: old.track.id });
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
  expect(String(fetchImpl.mock.calls[0][0])).toMatch(/^https:\/\/itunes\.apple\.com\/search/);
  const signal = fetchImpl.mock.calls[0][1]?.signal;
  const queued = dashboard({ type: "enrich", trackId: second.track.id });
  await popup({ type: "popup-state" });
  expect(await dashboard({ type: "clear-data" })).toEqual({ ok: true });
  expect(signal?.aborted).toBe(true);
  itunes.resolve(Response.json({ results: [{ trackName: old.track.title, artistName: old.track.artist }] }));
  expect(await active).toMatchObject({ ok: false });
  expect(await queued).toMatchObject({ ok: false });
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.advanceTimersByTimeAsync(1100);
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(data).toEqual({ listeningLogMeta: { version: 1, startedAt: expect.any(Number), months: [] } });
});

it("discards automatic enrichment when auto-import consent is withdrawn, even after re-enabling", async () => {
  const actual = await vi.importActual<typeof import("../src/shared/metadata")>("../src/shared/metadata");
  vi.mocked(enrichKeyless).mockImplementation(actual.enrichKeyless);
  const itunes = deferred<Response>();
  const fetchImpl = vi.fn<typeof fetch>().mockReturnValueOnce(itunes.promise);
  vi.stubGlobal("fetch", fetchImpl);
  const { chrome, data, dashboard, listen } = await startBackground();
  expect(await listen()).toMatchObject({ accepted: true });
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
  expect(await dashboard({ type: "consent-update", global: "share", autoImport: false, allSites: false })).toEqual({ ok: true });
  expect(fetchImpl.mock.calls[0][1]?.signal?.aborted).toBe(true);
  itunes.resolve(Response.json({ results: [] }));
  expect(await dashboard({ type: "consent-update", global: "share", autoImport: true, allSites: false })).toEqual({ ok: true });
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.advanceTimersByTimeAsync(1100);
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(data.library?.[0].metadataPermission).toBeUndefined();
  expect(data.library?.[0].metaCheckedAt).toBeUndefined();
});

it.each([false, true])("keeps legacy tracks local on startup and consent save (prior consent %s)", async priorConsent => {
  const pendingTrack = { id: "ext:dummy-legacy", title: "Dummy legacy", artist: "Dummy artist", tags: [] };
  const consent = priorConsent ? { version: 1, decidedAt: 1, global: "off" as const, autoImport: false, allSites: false } : undefined;
  const fetchImpl = vi.fn();
  vi.stubGlobal("fetch", fetchImpl);
  const { chrome, dashboard } = await startBackground({
    consent, settings: aiHttpSettings, library: [{ ...libraryEntry, track: pendingTrack, metaCheckedAt: undefined }, libraryEntry],
  });
  expect(await dashboard({ type: "consent-update", global: "off", autoImport: false, allSites: false })).toEqual({ ok: true });
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.advanceTimersByTimeAsync(1100);
  expect(enrichKeyless).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(await dashboard({ type: "enrich", trackId: pendingTrack.id })).toEqual({ ok: true });
  expect(enrichKeyless).toHaveBeenCalledOnce();
  expect(enrichKeyless).toHaveBeenCalledWith(pendingTrack, expect.any(Object));
});

it("keeps an undecided install silent and creates persistent offscreen after consent", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { chrome, data, dashboard, listen, pageState, popup } = await startBackground({
    consent: undefined, settings: { ...aiHttpSettings, autoImport: true }, library: [{ ...libraryEntry, metaCheckedAt: undefined }],
  });
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  expect(chrome.offscreen.createDocument).not.toHaveBeenCalled();
  expect(await listen()).toEqual({ accepted: false });
  expect(await pageState({ title: "Fixture", artist: "Example", playing: true })).toEqual({ accepted: false });
  expect(data.library?.[0].plays).toBe(0);
  expect(await popup({ type: "popup-state" })).toMatchObject({ state: { consentPending: true } });
  await vi.advanceTimersByTimeAsync(1100);
  expect(fetch).not.toHaveBeenCalled();
  expect(enrichKeyless).not.toHaveBeenCalled();
  chrome.runtime.getContexts.mockResolvedValueOnce([]);
  expect(await dashboard({ type: "consent-update", global: "off", autoImport: false, allSites: false })).toEqual({ ok: true });
  expect(chrome.offscreen.createDocument).toHaveBeenCalledExactlyOnceWith({
    url: "offscreen.html", reasons: ["WEB_RTC"], justification: expect.any(String),
  });
});

it("backs off offscreen creation across worker restarts and stops after six attempts", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("test is offline")));
  const session = {};
  const first = await startBackground({}, {}, session);
  first.chrome.runtime.getContexts.mockResolvedValue([]);
  first.chrome.offscreen.createDocument.mockRejectedValue(new Error("document unavailable"));
  first.chrome.runtime.onStartup.emit();
  await first.popup({ type: "popup-state" });
  expect(first.chrome.offscreen.createDocument).toHaveBeenCalledOnce();
  expect(first.chrome.alarms.create).toHaveBeenCalledWith("offscreen-retry", { when: Date.now() + 30_000 });

  vi.clearAllTimers();
  vi.resetModules();
  const { chrome, popup, data } = await startBackground(first.data, {}, session);
  chrome.runtime.getContexts.mockResolvedValue([]);
  chrome.offscreen.createDocument.mockRejectedValue(new Error("document unavailable"));
  const wake = async () => {
    chrome.runtime.onStartup.emit();
    chrome.runtime.onMessage.emit({ target: "background", type: "offscreen-ready" }, {
      id: "test", url: chrome.runtime.getURL("offscreen.html"),
    }, vi.fn());
    await popup({ type: "popup-state" });
  };
  expect(chrome.offscreen.createDocument).not.toHaveBeenCalled();
  for (const [index, delay] of [30_000, 60_000, 120_000, 240_000, 300_000].entries()) {
    await vi.advanceTimersByTimeAsync(delay - 1);
    await wake();
    expect(chrome.offscreen.createDocument).toHaveBeenCalledTimes(index);
    await vi.advanceTimersByTimeAsync(1);
    chrome.alarms.onAlarm.emit({ name: "offscreen-retry" });
    await wake();
    expect(chrome.offscreen.createDocument).toHaveBeenCalledTimes(index + 1);
  }
  await vi.advanceTimersByTimeAsync(3_600_000);
  await wake();
  expect(chrome.offscreen.createDocument).toHaveBeenCalledTimes(5);
  expect(data.network).toBe("error");
  expect(await popup({ type: "global-rejoin" })).toEqual({ ok: true });
  expect(chrome.offscreen.createDocument).toHaveBeenCalledTimes(6);
});

it("closes a document after a failed sharing revocation and backs off reopening it", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("test is offline")));
  const { chrome, dashboard, popup } = await startBackground();
  chrome.runtime.sendMessage.mockImplementation(async message => {
    if (message.type === "publish") throw new Error("document not responding");
    return { ok: true };
  });
  chrome.offscreen.closeDocument.mockImplementation(async () => { chrome.runtime.getContexts.mockResolvedValue([]); });
  await dashboard({ type: "consent-update", global: "receive", allSites: false, autoImport: false });
  expect(chrome.offscreen.closeDocument).toHaveBeenCalledOnce();
  expect(chrome.offscreen.createDocument).not.toHaveBeenCalled();
  chrome.runtime.onStartup.emit();
  await popup({ type: "popup-state" });
  expect(chrome.offscreen.createDocument).not.toHaveBeenCalled();

  chrome.offscreen.createDocument.mockImplementation(async () => {
    chrome.runtime.getContexts.mockResolvedValue([{ contextId: "replacement" }]);
    chrome.runtime.onMessage.emit({ target: "background", type: "offscreen-ready" }, {
      id: "test", url: chrome.runtime.getURL("offscreen.html"),
    }, vi.fn());
  });
  await vi.advanceTimersByTimeAsync(30_000);
  chrome.alarms.onAlarm.emit({ name: "offscreen-retry" });
  await popup({ type: "popup-state" });
  await popup({ type: "popup-state" });
  expect(chrome.offscreen.createDocument).toHaveBeenCalledOnce();
  expect(chrome.offscreen.closeDocument).toHaveBeenCalledOnce();
  expect(chrome.runtime.sendMessage.mock.calls.filter(([message]) => message.type === "publish").slice(-2))
    .toEqual([[expect.objectContaining({ global: "receive" })], [expect.objectContaining({ global: "receive" })]]);
  expect(chrome.alarms.create).toHaveBeenLastCalledWith("offscreen-retry", { when: Date.now() + 60_000 });
});

it("does not reset recovery when a replacement acknowledges settings and then disappears", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("test is offline")));
  const { chrome, popup } = await startBackground();
  chrome.runtime.getContexts.mockResolvedValue([]);
  chrome.offscreen.createDocument.mockImplementation(async () => {
    chrome.runtime.getContexts.mockResolvedValue([{ contextId: `replacement-${chrome.offscreen.createDocument.mock.calls.length}` }]);
  });
  chrome.runtime.sendMessage.mockImplementation(async message => {
    if (message.type === "publish") chrome.runtime.getContexts.mockResolvedValue([]);
    return { ok: true };
  });
  const wake = async () => {
    chrome.runtime.onStartup.emit();
    await popup({ type: "popup-state" });
  };
  await wake();
  for (const [index, delay] of [60_000, 60_000, 120_000, 240_000, 300_000].entries()) {
    await vi.advanceTimersByTimeAsync(delay);
    chrome.alarms.onAlarm.emit({ name: "offscreen-retry" });
    await popup({ type: "popup-state" });
    expect(chrome.offscreen.createDocument).toHaveBeenCalledTimes(index + 2);
  }
  await vi.advanceTimersByTimeAsync(3_600_000);
  await wake();
  expect(chrome.offscreen.createDocument).toHaveBeenCalledTimes(6);
});

it("requires a new confirmation when the AI destination changes", async () => {
  const { dashboard, data } = await startBackground({ settings: aiHttpSettings });
  const ai = structuredClone(aiHttpSettings.ai);
  setDefaultModel(ai, { providerId: ai.defaultModel!.providerId, model: "other-fixture-model" });
  const request = { type: "settings-update" as const, settings: { ai }, aiRevision: data.settings!.ai.updatedAt };
  expect(await dashboard(request)).toMatchObject({ ok: false });
  expect(data.settings?.ai.defaultModel).toEqual(aiHttpSettings.ai.defaultModel);
  const saved = await dashboard({ ...request, aiApprovals: [aiTarget(ai)] });
  expect(saved).toEqual({ ok: true, aiRevision: data.settings!.ai.updatedAt, aiConsent: data.aiConsent });
  expect(data.settings!.ai.updatedAt).not.toBe(request.aiRevision);
  expect(data.aiConsent).toMatchObject({ at: expect.any(Number), target: aiTarget(ai) });
  expect(await dashboard({ ...request, aiApprovals: [aiTarget(ai)] })).toMatchObject({ ok: false, error: expect.stringContaining("変更") });
});

it("removes a locally saved API key before onboarding without enabling AI", async () => {
  const settings = structuredClone(aiHttpSettings);
  patchProvider(settings.ai, settings.ai.defaultModel!.providerId, { apiKey: "dummy-key" });
  const { chrome, dashboard, data } = await startBackground({ settings, consent: undefined, aiConsent: undefined });
  const ai = structuredClone(settings.ai);
  patchProvider(ai, ai.defaultModel!.providerId, { apiKey: "" });
  expect(await dashboard({ type: "settings-update", settings: { ai }, aiRevision: data.settings!.ai.updatedAt })).toMatchObject({ ok: true, aiRevision: expect.any(String) });
  expect(resolveAiTarget(data.settings!)?.apiKey).toBe("");
  expect(data.aiConsent).toBeUndefined();
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
});

it("checks host permission for a new task destination and gives offscreen only that task's approved settings", async () => {
  const { chrome, dashboard, data } = await startBackground({ settings: aiHttpSettings });
  const ai = structuredClone(data.settings!.ai);
  const providerId = createProvider(ai, "試験の作曲接続");
  patchProvider(ai, providerId, { baseUrl: "https://music.example.invalid/v1", apiKey: "dummy-composition-key" });
  const aiLocal = { ...data.settings!.aiLocal, tasks: {
    composition: { ref: { providerId, model: "dummy-music" }, reasoningEffort: "none" as const },
  } };
  const target = resolveAiTarget({ ai, aiLocal }, "composition")!;
  const request = { type: "settings-update" as const, settings: { ai, aiLocal }, aiApprovals: [aiTarget(target)], aiRevision: ai.updatedAt };
  chrome.permissions.contains.mockResolvedValueOnce(false);
  expect(await dashboard(request)).toMatchObject({ ok: false });
  expect(data.settings?.aiLocal.tasks).toEqual({});
  expect(await dashboard(request)).toMatchObject({ ok: true, aiRevision: expect.any(String) });
  const read: AiSongContextRequest = { target: "background", type: "ai-song-context", scope: "ai", task: "composition" };
  const fromOffscreen = { id: "test", url: chrome.runtime.getURL("offscreen.html") };
  const reply = await new Promise(resolve => chrome.runtime.onMessage.emit(read, fromOffscreen, resolve));
  expect(reply).toMatchObject({ ok: true, ai: { settings: { ai: target }, httpAllowed: true } });
  expect(JSON.stringify(reply)).not.toContain("試験の作曲接続");
  const revoked = chrome.permissions.contains.mockResolvedValueOnce(false);
  const denied = await new Promise(resolve => chrome.runtime.onMessage.emit(read, fromOffscreen, resolve));
  expect(revoked).toHaveBeenCalledWith({ origins: ["https://music.example.invalid/*"] });
  expect(denied).toMatchObject({ ok: true, ai: { settings: { ai: { apiKey: "" } }, httpAllowed: false } });
});

it("opens onboarding on update when the stored disclosure version is obsolete", async () => {
  const { chrome, popup } = await startBackground({
    consent: { version: 0, decidedAt: 1, global: "share", autoImport: true, allSites: false },
  });
  chrome.runtime.onInstalled.emit({ reason: "update", previousVersion: "0.0.0" });
  await popup({ type: "popup-state" });
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  expect(chrome.tabs.create).toHaveBeenCalledWith({ url: "chrome-extension://test/dashboard.html#welcome" });
});

it("opens onboarding on a new install", async () => {
  const { chrome, popup } = await startBackground({ consent: undefined });
  chrome.tabs.create.mockClear();
  chrome.runtime.onInstalled.emit({ reason: "install" });
  await popup({ type: "popup-state" });
  expect(chrome.tabs.create).toHaveBeenCalledWith({ url: "chrome-extension://test/dashboard.html#welcome" });
});

it("passes only an empty public profile and list to receive mode", async () => {
  const { chrome, dashboard } = await startBackground({ consent: undefined, library: [{ ...libraryEntry, shared: true }] });
  expect(await dashboard({ type: "consent-update", global: "receive", autoImport: false, allSites: false })).toEqual({ ok: true });
  const publishes = chrome.runtime.sendMessage.mock.calls.map(([message]) => message).filter(message => message.type === "publish");
  expect(publishes.at(-1)).toMatchObject({ global: "receive", tracks: [], profile: tasteProfile([]) });
});

it("shares listener tags while using MusicBrainz tags in local recommendations", async () => {
  const metadata = await vi.importActual<typeof import("../src/shared/metadata")>("../src/shared/metadata");
  vi.mocked(enrichKeyless).mockImplementation(metadata.enrichKeyless);
  vi.mocked(fetchYouTubeTrack).mockResolvedValueOnce({ ...youtubeTrack, tags: [] });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    switch (new URL(url).hostname) {
      case "itunes.apple.com":
        return Response.json({ results: [{ trackName: "Track", artistName: "Artist", primaryGenreName: "Pop" }] });
      case "musicbrainz.org":
        return Response.json({ artists: [{ tags: [{ name: "Jazz", count: 2 }, { name: "Study", count: 1 }] }] });
      default:
        throw new Error("Unexpected fixture lookup");
    }
  }));
  const candidate: Track = { id: "yt:dummyVid003", youtubeId: "dummyVid003", title: "Jazz song", artist: "Other artist", tags: ["jazz"] };
  const legacy: LibraryEntry = { ...libraryEntry, shared: true, track: {
    id: "yt:dummyVid002", youtubeId: "dummyVid002", title: "Legacy song", artist: "Legacy artist", tags: ["ambient", "rock"],
  } };
  const { chrome, data, dashboard } = await startBackground({
    library: [legacy], peersProtocol: PROTOCOL_VERSION, peers: { "fixture-peer": {
      id: "fixture-peer", name: "Peer", tracks: [{ track: candidate, rating: 1 }], nearby: false, lastSeen: Date.now(),
      profile: tasteProfile([{ ...libraryEntry, track: candidate, liked: true }]),
    } },
  });
  expect(await dashboard({ type: "library-add", url: "https://youtu.be/dummyVid001", tags: ["作業用"], liked: true }))
    .toEqual({ ok: true });
  await vi.waitFor(() => expect(data.library?.[1].metaCheckedAt).toEqual(expect.any(Number)));
  expect(data.library?.[0]).toEqual(legacy);
  const enriched = data.library![1];
  expect(enriched).toMatchObject({ listenerTags: ["study"], track: { tags: ["study", "pop", "jazz"] } });
  await vi.advanceTimersByTimeAsync(1100);
  expect(data.recommendations).toEqual([expect.objectContaining({
    track: candidate, reasons: expect.arrayContaining([{ type: "shared-tags", tags: ["jazz"] }]),
  })]);

  const published = chrome.runtime.sendMessage.mock.calls.map(([message]) => message).reverse().find(message => message.type === "publish");
  expect(published.profile).toEqual(tasteProfile([{ ...enriched, track: { ...enriched.track, tags: ["study"] } }]));
  const messages: string[] = [];
  const sender = new ProtocolHost({ sendMessage: (_to, payload) => messages.push(payload), updatePosition: () => {} }, () => {});
  sender.publish(published);
  sender.receive("dummy-receiver", JSON.stringify({ t: "list-req", v: PROTOCOL_VERSION }));
  expect(JSON.parse(messages.at(-1)!).tracks.map(({ track }: { track: Track }) => [track.id, track.tags])).toEqual([
    [youtubeTrack.id, ["study"]], [legacy.track.id, []],
  ]);
});

it("shares newly added editor tags and stops sharing them when removed", async () => {
  const legacy = { ...libraryEntry, shared: true, track: { ...youtubeTrack, tags: ["jazz", "rock"] } };
  const { chrome, data, dashboard } = await startBackground({ library: [legacy] });
  const publishedTags = () => chrome.runtime.sendMessage.mock.calls.map(([message]) => message).reverse()
    .find(message => message.type === "publish")?.tracks[0].track.tags;
  expect(publishedTags()).toEqual([]);
  const edit = (tags: string[], addedTags: string[]) => dashboard({
    type: "library-update", trackId: legacy.track.id, patch: { tags, addedTags },
  });
  expect(await edit(["jazz", "rock", "study"], ["study"])).toEqual({ ok: true });
  await vi.waitFor(() => expect(publishedTags()).toEqual(["study"]));
  expect(await edit(["jazz", "rock"], [])).toEqual({ ok: true });
  await vi.waitFor(() => expect(publishedTags()).toEqual([]));
  expect(data.library?.[0].track).toEqual(legacy.track);
});

it("keeps the shared list and revision across a later startup with a reordered library", async () => {
  const first = await startBackground({ library: sharedLibraryFixture(1000, "shift") });
  const published = first.chrome.runtime.sendMessage.mock.calls.map(([message]) => message).find(message => message.type === "publish")!;
  const revision = structuredClone(first.data.publishRevision);
  expect(published.tracks).toHaveLength(150);
  vi.clearAllTimers();
  vi.resetModules();
  vi.setSystemTime(Date.now() + 60_000);
  const second = await startBackground({ ...first.data, library: first.data.library!.slice().reverse() });
  const repeated = second.chrome.runtime.sendMessage.mock.calls.map(([message]) => message).find(message => message.type === "publish")!;
  expect(repeated.tracks).toEqual(published.tracks);
  expect(repeated.rev).toBe(published.rev);
  expect(second.data.publishRevision).toEqual(revision);
});

it("reconstructs the representative shared list through the receive-mode wire path", async () => {
  const source = await startBackground({ library: sharedLibraryFixture(1000, "shift") });
  const published = source.chrome.runtime.sendMessage.mock.calls.map(([message]) => message).find(message => message.type === "publish")!;
  const messages: string[] = [];
  const sender = new ProtocolHost({ sendMessage: (_to, payload) => messages.push(payload), updatePosition: () => {} }, () => {});
  sender.publish(published);
  sender.receive("dummy-receiver", JSON.stringify({ t: "list-req", v: PROTOCOL_VERSION }));
  expect(messages.map(payload => JSON.parse(payload).t)).toEqual(["hello", "list"]);
  vi.clearAllTimers();
  vi.resetModules();
  const receiver = await startBackground({
    consent: { version: 1, decidedAt: 1, global: "receive", autoImport: false, allSites: false },
  });
  const origin = { id: "test", url: receiver.chrome.runtime.getURL("offscreen.html") };
  const receiverHost = new ProtocolHost({ sendMessage: () => {}, updatePosition: () => {} },
    event => receiver.chrome.runtime.onMessage.emit(event, origin, () => {}));
  receiverHost.publish({ ...published, global: "receive", tracks: [], profile: tasteProfile([]) });
  for (const payload of messages) receiverHost.receive("dummy-sender", payload);
  await receiver.dashboard({ type: "settings-update", settings: { overlayEnabled: true } });
  expect(receiver.data.peers?.["dummy-sender"].tracks).toHaveLength(150);
  const tracks = receiver.data.peers!["dummy-sender"].tracks;
  expect(receiver.data.peers!["dummy-sender"].profile).toEqual(tasteProfile(tracks.map(({ track, rating }) => ({
    track, liked: rating >= 0.8, disliked: rating === 0,
    plays: Math.max(0, Math.round((rating - 0.3) / 0.05)), skips: 0, addedAt: 0, shared: true,
  }))));
  const reconstructed = receiver.data.peers!["dummy-sender"].profile;
  expect(cosine(published.profile.vector, reconstructed.vector)).toBeGreaterThan(0.97);
  expect(distance3(published.profile.position, reconstructed.position) * 100).toBeLessThan(5);
});

it("uses received track lists for recommendations without an AOI boost", async () => {
  const { chrome, data, dashboard } = await startBackground({
    consent: { version: 1, decidedAt: 1, global: "receive", autoImport: false, allSites: false },
  });
  const sender = { id: "test", url: chrome.runtime.getURL("offscreen.html") };
  chrome.runtime.onMessage.emit({ target: "background", type: "peer-hello", id: "fixture-peer", profile: tasteProfile([libraryEntry]), rev: 1, count: 1 }, sender, () => {});
  chrome.runtime.onMessage.emit({ target: "background", type: "peer-aoi", id: "fixture-peer", nearby: true }, sender, () => {});
  chrome.runtime.onMessage.emit({ target: "background", type: "peer-list", id: "fixture-peer", rev: 1, tracks: [{ track: youtubeTrack, rating: 1 }] }, sender, () => {});
  await dashboard({ type: "settings-update", settings: { overlayEnabled: true } });
  await vi.advanceTimersByTimeAsync(1100);
  expect(data.peers?.["fixture-peer"].nearby).toBe(false);
  expect(data.recommendations).toEqual([expect.objectContaining({ track: youtubeTrack })]);
});

it("stops public sharing before a receive-mode settings change resolves", async () => {
  const { chrome, dashboard } = await startBackground({ library: [{ ...libraryEntry, shared: true }] });
  chrome.runtime.sendMessage.mockClear();
  expect(await dashboard({ type: "consent-update", global: "receive", autoImport: false, allSites: false })).toEqual({ ok: true });
  const publish = chrome.runtime.sendMessage.mock.calls.map(([message]) => message).filter(message => message.type === "publish").at(-1);
  expect(publish).toMatchObject({ global: "receive", tracks: [], profile: tasteProfile([]) });
});

it("requires an explicit library choice before enabling sharing", async () => {
  const { chrome, dashboard } = await startBackground({ consent: undefined });
  expect(await dashboard({ type: "consent-update", global: "share", autoImport: false, allSites: false })).toMatchObject({ ok: false });
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
});

it("shares every non-disliked library track after the explicit all-tracks choice", async () => {
  const { data, dashboard } = await startBackground({ consent: undefined, library: [libraryEntry, {
    ...libraryEntry, disliked: true, track: { ...youtubeTrack, id: "yt:dummyVid002", youtubeId: "dummyVid002" },
  }] });
  expect(await dashboard({ type: "consent-update", global: "share", autoImport: false, allSites: false, shareLibrary: "all" })).toEqual({ ok: true });
  expect(data.library?.map(entry => entry.shared)).toEqual([true, false]);
});

it.each(["dashboard.html", "popup.html", "player.html"])("accepts sleep timers from %s and exposes the deadline", async page => {
  const { chrome, popup } = await startBackground();
  const reply = vi.fn();
  chrome.runtime.onMessage.emit({ target: "background", type: "sleep-timer", value: 30 },
    { id: "test", url: chrome.runtime.getURL(page) }, reply);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
  expect(await popup({ type: "popup-state" })).toMatchObject({ ok: true,
    state: { sleepTimer: { deadline: expect.any(Number) } } });
  expect(chrome.alarms.create).toHaveBeenCalledWith("player-sleep-timer", { when: expect.any(Number) });
  expect(await popup({ type: "sleep-timer", value: null })).toEqual({ ok: true });
  expect(await popup({ type: "popup-state" })).toMatchObject({ ok: true, state: { sleepTimer: undefined } });
});

it("rejects an invalid sleep duration and ignores untrusted timer senders", async () => {
  const { chrome, popup } = await startBackground();
  expect(await popup({ type: "sleep-timer", value: 10 } as unknown as WithoutTarget<PopupRequest>)).toMatchObject({ ok: false });
  for (const sender of [
    { id: "test", url: "https://example.test/" },
    { id: "other-extension", url: chrome.runtime.getURL("popup.html") },
  ]) {
    const reply = vi.fn();
    chrome.runtime.onMessage.emit({ target: "background", type: "sleep-timer", value: 15 }, sender, reply);
    await popup({ type: "popup-state" });
    expect(reply).not.toHaveBeenCalled();
  }
  expect(chrome.alarms.create).not.toHaveBeenCalledWith("player-sleep-timer", expect.anything());
});

it("clears the sleep deadline and alarm during complete data deletion", async () => {
  const { chrome, popup, dashboard } = await startBackground();
  await popup({ type: "sleep-timer", value: 60 });
  chrome.runtime.getContexts.mockResolvedValue([]);
  expect(await dashboard({ type: "clear-data" })).toEqual({ ok: true });
  expect(chrome.alarms.clear).toHaveBeenCalledWith("player-sleep-timer");
  expect(await popup({ type: "popup-state" })).toMatchObject({ ok: true, state: { sleepTimer: undefined } });
});

it("preserves LocalizedError and AppError across en/zh_CN while redacting raw CJK Error messages", async () => {
  const { chrome, dashboard } = await startBackground();
  (chrome as unknown as { i18n?: { getUILanguage: () => string } }).i18n = { getUILanguage: () => "en" };
  expect(await dashboard({ type: "playlist-delete", id: "missing-playlist" })).toEqual({
    ok: false,
    errorCode: "playlistsPlaylistNotFound",
    error: "Playlist not found.",
  });

  (chrome as unknown as { i18n?: { getUILanguage: () => string } }).i18n = { getUILanguage: () => "zh_CN" };
  expect(await dashboard({ type: "playlist-delete", id: "missing-playlist" })).toEqual({
    ok: false,
    errorCode: "playlistsPlaylistNotFound",
    error: "未找到播放列表。",
  });

  chrome.storage.local.set.mockRejectedValueOnce(new Error("raw internal エラー detail"));
  const redacted = await dashboard({ type: "settings-update", settings: { playbackTarget: "panel" } });
  expect(redacted).toEqual({
    ok: false,
    errorCode: "errActionFailed",
    error: "操作失败，请稍后重试。",
  });
});

it("accepts radio-stop only from the dashboard, popup and side panel", async () => {
  const radioEntries = Array.from({ length: 6 }, (_, index): LibraryEntry => ({ ...libraryEntry,
    track: { ...youtubeTrack, id: `yt:dummyRad20${index}`, youtubeId: `dummyRad20${index}`, title: `Track ${index}`, artist: `Artist ${index}` } }));
  const radio = await startBackground({ library: radioEntries });
  Object.assign(radio.chrome.tabs, { create: vi.fn().mockResolvedValue({ id: 17 }) });
  expect(await radio.dashboard({ type: "radio-start", seed: { kind: "taste" } })).toEqual({ ok: true });
  for (const sender of [
    { id: "test", frameId: 0, url: "https://open.spotify.com/", tab: { id: 95, url: "https://open.spotify.com/" } as chrome.tabs.Tab },
    { id: "test", url: radio.chrome.runtime.getURL("offscreen.html") },
    { id: "test", url: radio.chrome.runtime.getURL("unknown.html") },
  ]) {
    const reply = vi.fn();
    const handled = (radio.chrome.runtime.onMessage as unknown as { emit: (...args: unknown[]) => void }).emit({ target: "background", type: "radio-stop" }, sender, reply);
    expect(handled).toBeUndefined();
    for (let count = 0; count < 10; count++) await Promise.resolve();
    expect(reply).not.toHaveBeenCalled();
    expect(radio.data.player!.source).toBe("radio");
    expect(radio.data.radio).toMatchObject({ seed: { kind: "taste" } });
  }
});

describe("track credits", () => {
  const credits: TrackCredits = [{ role: "composer", names: ["Writer"] }];
  const creditsRequest = (dashboard: (request: DashboardInput) => Promise<DashboardResult>, trackId = youtubeTrack.id, cachedOnly?: true) =>
    dashboard({ type: "track-credits", trackId, ...(cachedOnly ? { cachedOnly } : {}) }) as Promise<TrackCreditsResult>;

  it("does not look up credits before setup unless the track was added manually", async () => {
    const { dashboard } = await startBackground({ consent: undefined, library: [libraryEntry] });
    expect(await creditsRequest(dashboard)).toMatchObject({ ok: false, errorCode: "errEnrichSetupRequired" });
    expect(await creditsRequest(dashboard, "yt:missing")).toMatchObject({ ok: false, errorCode: "errCreditsFailed" });
    expect(fetchTrackCredits).not.toHaveBeenCalled();
  });

  it("looks up credits for a manually added track before setup", async () => {
    vi.mocked(fetchTrackCredits).mockResolvedValueOnce(credits);
    const { dashboard } = await startBackground({ consent: undefined, library: [eligibleEntry] });
    expect(await creditsRequest(dashboard)).toEqual({ ok: true, credits, complete: false });
    expect(fetchTrackCredits).toHaveBeenCalledOnce();
    expect(vi.mocked(fetchTrackCredits).mock.calls[0][0]).toEqual(youtubeTrack);
  });

  it("never looks up credits for an AI song", async () => {
    const track: Track = { id: "local:dummy", localAudioId: "dummy", title: "Song", artist: "", tags: [] };
    const { dashboard } = await startBackground({ library: [{ ...eligibleEntry, track }] });
    expect(await creditsRequest(dashboard, track.id)).toEqual({ ok: true, credits: [], complete: true });
    expect(fetchTrackCredits).not.toHaveBeenCalled();
  });

  it("answers from saved credits without a lookup", async () => {
    const fetchImpl = vi.fn();
    vi.stubGlobal("fetch", fetchImpl);
    const metaCache = { "ta:artist|track": { checkedAt: Date.now(), accessedAt: Date.now(), tags: [], credits, creditsComplete: true } };
    const { dashboard } = await startBackground({ library: [libraryEntry], metaCache } as Partial<LocalData>);
    expect(await creditsRequest(dashboard)).toEqual({ ok: true, credits, complete: true });
    expect(await creditsRequest(dashboard, youtubeTrack.id, true)).toEqual({ ok: true, credits, complete: true });
    expect(fetchTrackCredits).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("answers a cache-only request without a lookup when nothing is saved", async () => {
    const { dashboard } = await startBackground({ library: [libraryEntry] });
    expect(await creditsRequest(dashboard, youtubeTrack.id, true)).toEqual({ ok: true, credits: [], complete: false });
    expect(fetchTrackCredits).not.toHaveBeenCalled();
  });

  it("shares one lookup between concurrent requests for the same track", async () => {
    const lookup = deferred<TrackCredits>();
    vi.mocked(fetchTrackCredits).mockReturnValueOnce(lookup.promise);
    const { dashboard } = await startBackground({ library: [libraryEntry] });
    const first = creditsRequest(dashboard);
    const second = creditsRequest(dashboard);
    await vi.waitFor(() => expect(fetchTrackCredits).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(0);
    lookup.resolve(credits);
    expect(await first).toEqual({ ok: true, credits, complete: false });
    expect(await second).toEqual({ ok: true, credits, complete: false });
    expect(fetchTrackCredits).toHaveBeenCalledOnce();
  });

  it("reports a failed lookup as a short error", async () => {
    vi.mocked(fetchTrackCredits).mockRejectedValueOnce(new MetadataError("MusicBrainz", 503));
    const { dashboard } = await startBackground({ library: [libraryEntry] });
    expect(await creditsRequest(dashboard)).toMatchObject({ ok: false, errorCode: "errCreditsFailed" });
  });

  it("also looks up credits when the user fills in track info, without delaying the reply", async () => {
    const lookup = deferred<TrackCredits>();
    vi.mocked(fetchTrackCredits).mockReturnValueOnce(lookup.promise);
    const { dashboard } = await startBackground({ library: [libraryEntry] });
    expect(await dashboard({ type: "enrich", trackId: youtubeTrack.id })).toEqual({ ok: true });
    expect(enrichKeyless).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(fetchTrackCredits).toHaveBeenCalledOnce());
    // The dashboard's cache-only request waits for the running lookup instead of starting another one.
    const cached = creditsRequest(dashboard, youtubeTrack.id, true);
    await vi.advanceTimersByTimeAsync(0);
    lookup.resolve(credits);
    expect(await cached).toEqual({ ok: true, credits, complete: false });
    expect(fetchTrackCredits).toHaveBeenCalledOnce();
  });

  it("reports the new track ID when filling in track info merges entries", async () => {
    const imported = { ...youtubeTrack, id: "yt:dummyVid002", youtubeId: "dummyVid002", title: "Alternate Track" };
    const { dashboard } = await startBackground({ library: [libraryEntry, { ...libraryEntry, track: imported }] });
    vi.mocked(enrichKeyless).mockResolvedValueOnce({ ...imported, title: youtubeTrack.title });
    expect(await dashboard({ type: "enrich", trackId: imported.id })).toEqual({ ok: true, trackId: youtubeTrack.id });
    await vi.waitFor(() => expect(fetchTrackCredits).toHaveBeenCalledOnce());
    expect(vi.mocked(fetchTrackCredits).mock.calls[0][0].id).toBe(youtubeTrack.id);
  });

  it("does not look up credits during automatic enrichment", async () => {
    const { chrome } = await startBackground({ library: [{ ...eligibleEntry, metaCheckedAt: undefined }] });
    chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
    await vi.waitFor(() => expect(enrichKeyless).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchTrackCredits).not.toHaveBeenCalled();
  });

  it("keeps filling in track info successful when the credit lookup fails", async () => {
    vi.mocked(fetchTrackCredits).mockRejectedValueOnce(new MetadataError("MusicBrainz", 503));
    vi.mocked(enrichKeyless).mockResolvedValueOnce({ ...youtubeTrack, tags: ["rock", "jazz"] });
    const { dashboard, data } = await startBackground({ library: [libraryEntry] });
    expect(await dashboard({ type: "enrich", trackId: youtubeTrack.id })).toEqual({ ok: true });
    await vi.waitFor(() => expect(fetchTrackCredits).toHaveBeenCalledOnce());
    expect(data.library?.[0].track.tags).toContain("jazz");
  });

  it("skips the credit lookup when filling in track info fails", async () => {
    vi.mocked(enrichKeyless).mockRejectedValueOnce(new MetadataError("MusicBrainz", 503));
    const { dashboard } = await startBackground({ library: [libraryEntry] });
    expect(await dashboard({ type: "enrich", trackId: youtubeTrack.id })).toMatchObject({ ok: false });
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchTrackCredits).not.toHaveBeenCalled();
  });
});

describe("lyrics translation in the background", () => {
  const cached = { [`${"a".repeat(64)}:ja:none`]: { at: Date.now(), accessedAt: Date.now(), lines: [{ i: 0, t: "訳" }] } };
  const invoke = (chrome: Awaited<ReturnType<typeof startBackground>>["chrome"], url: string) => new Promise<unknown>(resolve => {
    chrome.runtime.onMessage.emit({ target: "background", type: "lyrics-translation-state" } as unknown as DashboardRequest, { id: "test", url }, resolve);
  });

  it("is off by default, is limited to the dashboard and side panel, and stays unavailable without lyrics", async () => {
    const { lyricsTranslationEnabled: _old, ...legacy } = aiHttpSettings;
    const { chrome, data } = await startBackground({ settings: legacy as typeof aiHttpSettings });
    expect(data.settings?.lyricsTranslationEnabled).toBeUndefined();
    expect((await readLocal()).settings.lyricsTranslationEnabled).toBe(false);
    const blocked = vi.fn();
    expect(chrome.runtime.onMessage.emit({ target: "background", type: "lyrics-translation-state" } as unknown as DashboardRequest,
      { id: "test", url: "https://www.youtube.com/", tab: { id: 95 } as chrome.tabs.Tab }, blocked)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(blocked).not.toHaveBeenCalled();
    expect(await invoke(chrome, chrome.runtime.getURL("dashboard.html"))).toEqual({ available: false });
    expect(await invoke(chrome, chrome.runtime.getURL("player.html"))).toEqual({ available: false });
  });

  it("erases cached translations on clear-data and when AI approval is withdrawn", async () => {
    const first = await startBackground({ settings: { ...aiHttpSettings, lyricsTranslationEnabled: true } });
    Object.assign(first.data, { lyricsTranslationCache: structuredClone(cached) });
    expect(await first.dashboard({ type: "clear-data" })).toEqual({ ok: true });
    expect(first.data).not.toHaveProperty("lyricsTranslationCache");

    vi.clearAllTimers();
    vi.resetModules();
    const { dashboard, data } = await startBackground({ settings: aiHttpSettings });
    Object.assign(data, { lyricsTranslationCache: structuredClone(cached) });
    // Turning the feature on keeps the cache.
    expect(await dashboard({ type: "settings-update", settings: { lyricsTranslationEnabled: true } })).toMatchObject({ ok: true });
    expect(data.settings?.lyricsTranslationEnabled).toBe(true);
    expect(data).toHaveProperty("lyricsTranslationCache");
    const ai = structuredClone(aiHttpSettings.ai);
    setDefaultModel(ai, { providerId: ai.defaultModel!.providerId, model: "other-fixture-model" });
    expect(await dashboard({ type: "settings-update", settings: { ai }, aiApprovals: [aiTarget(ai)], aiRevision: data.settings!.ai.updatedAt }))
      .toMatchObject({ ok: true });
    expect(data).not.toHaveProperty("lyricsTranslationCache");
  });
});
