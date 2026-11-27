import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PEER_TTL_MS } from "../src/core/constants";
import { tasteProfile } from "../src/core/features";
import type { LibraryEntry, Track } from "../src/core/types";
import type { DashboardRequest, DashboardResult, OverlayInbound } from "../src/shared/messages";
import { enrichTrack, importTopTracks, refreshSpotify } from "../src/shared/spotify";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData, SpotifyAuth } from "../src/shared/storage";
import { fetchYouTubeTrack } from "../src/shared/youtube";

vi.mock("../src/shared/spotify", async (load) => ({
  ...await load<typeof import("../src/shared/spotify")>(),
  enrichTrack: vi.fn(), importTopTracks: vi.fn(), refreshSpotify: vi.fn(),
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

const youtubeTrack: Track = { id: "yt:dQw4w9WgXcQ", youtubeId: "dQw4w9WgXcQ", title: "Track", artist: "Artist", tags: ["rock"] };
const libraryEntry: LibraryEntry = {
  track: youtubeTrack, liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 1,
};
const auth: SpotifyAuth = { accessToken: "access", refreshToken: "refresh", expiresAt: 0 };
type DashboardInput<T extends DashboardRequest = DashboardRequest> = T extends DashboardRequest ? Omit<T, "target"> : never;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function startBackground(initial: Partial<LocalData> = {}, alarm?: { periodInMinutes: number }) {
  const data = structuredClone({ nodeId: "self", ...initial });
  const chrome = {
    alarms: { get: vi.fn().mockResolvedValue(alarm), create: vi.fn(), onAlarm: event<[{ name: string }]>() },
    action: { onClicked: event() },
    runtime: {
      id: "test",
      getURL: (path: string) => `chrome-extension://test/${path}`,
      getContexts: vi.fn().mockResolvedValue([{ contextId: "offscreen" }]),
      sendMessage: vi.fn().mockResolvedValue({ ok: true }),
      onMessage: event<[DashboardRequest, { id: string; url: string }, (result: DashboardResult) => void]>(),
      onConnect: event<[unknown]>(), onStartup: event(), onInstalled: event(),
    },
    storage: {
      local: {
        get: async () => structuredClone(data),
        set: async (patch: Partial<LocalData>) => { Object.assign(data, structuredClone(patch)); },
        remove: async (keys: (keyof LocalData)[]) => { for (const key of keys) delete data[key]; },
      },
      session: { get: async () => ({}), set: vi.fn() },
    },
    tabs: {
      get: vi.fn().mockResolvedValue({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }),
      onRemoved: event<[number]>(), onUpdated: event<[number, { url?: string }]>(),
    },
  };
  vi.stubGlobal("chrome", chrome);
  await import("../src/background/index");
  await vi.waitFor(() => expect(chrome.runtime.sendMessage).toHaveBeenCalled());
  function dashboard(request: DashboardInput): Promise<DashboardResult> {
    return new Promise((resolve) => chrome.runtime.onMessage.emit(
      { ...request, target: "background" } as DashboardRequest,
      { id: "test", url: chrome.runtime.getURL("dashboard.html") },
      resolve,
    ));
  }
  return { chrome, data, dashboard };
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("lets removals finish during Spotify enrichment and drops results for removed tracks", async () => {
  const { dashboard, data } = await startBackground({
    library: [libraryEntry], settings: { ...defaultSettings, spotifyClientId: "client" },
    spotifyAuth: { ...auth, expiresAt: Date.now() + 60_000 },
  });
  const response = deferred<Track>();
  vi.mocked(enrichTrack).mockReturnValueOnce(response.promise);
  const enrich = dashboard({ type: "enrich", trackId: youtubeTrack.id });
  await vi.waitFor(() => expect(enrichTrack).toHaveBeenCalledOnce());
  expect(await dashboard({ type: "library-remove", trackId: youtubeTrack.id })).toEqual({ ok: true });
  response.resolve({ ...youtubeTrack, tags: [...youtubeTrack.tags, "pop"] });
  expect(await enrich).toEqual({ ok: true });
  expect(data.library).toEqual([]);
});

it("merges Spotify enrichment into the latest library entry without reverting concurrent edits", async () => {
  const { dashboard, data } = await startBackground({
    library: [libraryEntry], settings: { ...defaultSettings, spotifyClientId: "client" },
    spotifyAuth: { ...auth, expiresAt: Date.now() + 60_000 },
  });
  const response = deferred<Track>();
  vi.mocked(enrichTrack).mockReturnValueOnce(response.promise);
  const enrich = dashboard({ type: "enrich", trackId: youtubeTrack.id });
  await vi.waitFor(() => expect(enrichTrack).toHaveBeenCalledOnce());
  expect(await dashboard({ type: "library-update", trackId: youtubeTrack.id, patch: { liked: true, tags: ["jazz"] } })).toEqual({ ok: true });
  response.resolve({ ...youtubeTrack, tags: ["rock", "pop"], durationSec: 123 });
  expect(await enrich).toEqual({ ok: true });
  expect(data.library).toEqual([{
    ...libraryEntry, liked: true, track: { ...youtubeTrack, tags: ["jazz", "pop"], durationSec: 123 },
  }]);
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
  await vi.waitFor(() => expect(overlay.postMessage).toHaveBeenCalledWith({ type: "overlay-result", ok: true }));
  expect(data.library?.map(({ track, liked }) => [track.id, liked])).toEqual([
    [youtubeTrack.id, true], [dashboardTrack.id, false],
  ]);
});

it("reuses a recurring alarm and prunes seven-day-old peers and their recommendations on its tick", async () => {
  const now = Date.now();
  const { chrome, data } = await startBackground({
    peers: {
      old: {
        id: "old", name: "Old", nearby: true, lastSeen: now - PEER_TTL_MS + 60 * 60_000,
        profile: tasteProfile([]), tracks: [{ track: youtubeTrack, rating: 1 }],
      },
      current: { id: "current", name: "Current", nearby: false, lastSeen: now, profile: tasteProfile([]), tracks: [] },
    },
    onlinePeerIds: ["old"],
  }, { periodInMinutes: 60 });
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

it("creates the hourly peer expiry alarm when the worker starts without one", async () => {
  const { chrome } = await startBackground();
  expect(chrome.alarms.create).toHaveBeenCalledExactlyOnceWith("peer-expiry", { periodInMinutes: 60 });
});
