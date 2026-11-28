import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PEER_TTL_MS } from "../src/core/constants";
import { tasteProfile } from "../src/core/features";
import { toWireTrack } from "../src/core/protocol";
import type { LibraryEntry, Track } from "../src/core/types";
import { defaultAiSettings } from "../src/shared/ai-config";
import type { DashboardRequest, DashboardResult, NowPlayingListened, NowPlayingResult, OverlayInbound, YoutubeInbound } from "../src/shared/messages";
import { enrichKeyless, MetadataError } from "../src/shared/metadata";
import { importTopTracks, refreshSpotify } from "../src/shared/spotify";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData, SpotifyAuth } from "../src/shared/storage";
import { fetchYouTubeTrack, youtubeThumbnail } from "../src/shared/youtube";
import { resolveYouTubeId } from "../src/shared/youtube-search";

vi.mock("../src/shared/spotify", async (load) => ({
  ...await load<typeof import("../src/shared/spotify")>(),
  importTopTracks: vi.fn(), refreshSpotify: vi.fn(),
}));
vi.mock("../src/shared/metadata", async (load) => ({
  ...await load<typeof import("../src/shared/metadata")>(),
  enrichKeyless: vi.fn(),
}));
vi.mock("../src/shared/youtube-search", () => ({
  resolveYouTubeId: vi.fn(),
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
const auth: SpotifyAuth = { accessToken: "access", refreshToken: "refresh", expiresAt: 0 };
type DashboardInput<T extends DashboardRequest = DashboardRequest> = T extends DashboardRequest ? Omit<T, "target"> : never;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function startBackground(
  initial: Partial<LocalData> = {}, alarms: Record<string, number> = {}, session: Record<string, unknown> = {},
) {
  const data = structuredClone({ nodeId: "self", ...initial });
  const chrome = {
    alarms: {
      get: vi.fn(async (name: string) => alarms[name] ? { periodInMinutes: alarms[name] } : undefined),
      create: vi.fn(), onAlarm: event<[{ name: string }]>(),
    },
    action: { onClicked: event() },
    permissions: { contains: vi.fn().mockResolvedValue(true) },
    runtime: {
      id: "test",
      getURL: (path: string) => `chrome-extension://test/${path}`,
      getContexts: vi.fn().mockResolvedValue([{ contextId: "offscreen" }]),
      sendMessage: vi.fn().mockResolvedValue({ ok: true }),
      onMessage: event<[DashboardRequest | NowPlayingListened, chrome.runtime.MessageSender, (result: DashboardResult | NowPlayingResult) => void]>(),
      onConnect: event<[unknown]>(), onStartup: event(), onInstalled: event(),
    },
    storage: {
      local: {
        get: async () => structuredClone(data),
        set: vi.fn(async (patch: Partial<LocalData>) => { Object.assign(data, structuredClone(patch)); }),
        remove: async (keys: (keyof LocalData)[]) => { for (const key of keys) delete data[key]; },
      },
      session: {
        get: async () => structuredClone(session),
        set: vi.fn(async (patch: Record<string, unknown>) => { Object.assign(session, structuredClone(patch)); }),
      },
    },
    tabs: {
      get: vi.fn().mockResolvedValue({ url: "https://www.youtube.com/watch?v=dummyVid001" }),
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
      (result) => resolve(result as DashboardResult),
    ));
  }
  function listen(message: Partial<NowPlayingListened> = {}, url = "https://open.spotify.com/", id = "test"): Promise<NowPlayingResult> {
    return new Promise((resolve) => chrome.runtime.onMessage.emit(
      { type: "np-listened", eventId: crypto.randomUUID(), title: "Track", artist: "Artist", ...message },
      { id, frameId: 0, tab: { id: 95, url } as chrome.tabs.Tab },
      (result) => resolve(result as NowPlayingResult),
    ));
  }
  function youtubeTab(id: number) {
    const port = {
      name: "yt", sender: { id: "test", frameId: 0, url: "https://www.youtube.com/watch", tab: { id } },
      onMessage: event<[YoutubeInbound]>(), onDisconnect: event(), postMessage: vi.fn(),
    };
    chrome.runtime.onConnect.emit(port);
    return port.onMessage.emit;
  }
  return { chrome, data, dashboard, listen, youtubeTab };
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.mocked(enrichKeyless).mockImplementation(async (track) => track);
  vi.mocked(resolveYouTubeId).mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const aiHttpSettings = { ...defaultSettings, ai: { ...defaultAiSettings, mode: "http" as const,
  baseUrl: "https://ai.example.invalid/v1", model: "dummy-model" } };

function aiCompletion(content: string): Response {
  return Response.json({ choices: [{ message: { content } }] });
}

it("never sends an AI request with AI disabled, including on an enrichment alarm or manual action", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  const { chrome, dashboard, data } = await startBackground({ library: [libraryEntry] });
  expect(await dashboard({ type: "ai-tag-now" })).toMatchObject({ ok: false });
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.advanceTimersByTimeAsync(100);
  expect(send).not.toHaveBeenCalled();
  expect(chrome.runtime.sendMessage.mock.calls.map(([message]) => message.type)).toEqual(["publish"]);
  expect(data.library?.[0].aiCheckedAt).toBeUndefined();
});

it("runs AI after keyless metadata, retries malformed JSON once, and reuses the ta cache", async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(aiCompletion("{broken"))
    .mockResolvedValueOnce(aiCompletion('{"tracks":[{"i":0,"tags":["j-pop","upbeat"]}]}'));
  vi.stubGlobal("fetch", request);
  vi.mocked(enrichKeyless).mockResolvedValueOnce({ ...youtubeTrack, tags: ["jazz"] });
  const { data, dashboard, chrome } = await startBackground({
    settings: aiHttpSettings, library: [{ ...libraryEntry, metaCheckedAt: undefined }],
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
      { ...libraryEntry, track: raw, aiTitleFallback: true },
      { ...libraryEntry, track: other, addedAt: 2 },
      { ...libraryEntry, track: rejected, addedAt: 3, aiTitleFallback: true },
      { ...libraryEntry, track: unrelated, addedAt: 4, aiTitleFallback: true },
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
  const { data } = await startBackground({ settings: aiHttpSettings, library: [libraryEntry], aiRequestTimes: history });
  await vi.waitFor(() => expect(data.aiStatus?.error).toContain("上限"));
  expect(request).not.toHaveBeenCalled();
  expect(data.library?.[0].aiCheckedAt).toBeUndefined();
});

it("keeps existing tags and puts validated AI tags within the existing shared-track limit", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(aiCompletion('{"tracks":[{"i":0,"tags":["j-pop"]}]}'));
  vi.stubGlobal("fetch", request);
  const tags = Array.from({ length: 24 }, (_, i) => `dummy-tag-${i}`);
  const { data } = await startBackground({ settings: aiHttpSettings,
    library: [{ ...libraryEntry, shared: true, track: { ...youtubeTrack, tags } }] });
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
  expect(await dashboard({ type: "library-update", trackId: youtubeTrack.id, patch: { liked: true, tags: ["jazz"] } })).toEqual({ ok: true });
  response.resolve({ ...youtubeTrack, tags: ["rock", "pop"], durationSec: 123 });
  expect(await enrich).toEqual({ ok: true });
  expect(data.library).toEqual([{
    ...libraryEntry, liked: true, metaCheckedAt: Date.now(), track: { ...youtubeTrack, tags: ["jazz", "pop"], durationSec: 123 },
  }]);
});

it("merges official titles across YouTube IDs and keeps the existing video, history, and queue references", async () => {
  const imported: Track = {
    ...youtubeTrack, id: "yt:abcdefghijk", youtubeId: "abcdefghijk",
    spotifyId: "0123456789012345678901", title: "Track alternate spelling", tags: ["jazz"],
  };
  const existing = { ...libraryEntry, disliked: true, plays: 2, skips: 3, lastPlayedAt: 15, source: "YouTube" };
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
      ...existing, liked: true, disliked: false, shared: true, plays: 6, skips: 4, lastPlayedAt: 20,
      metaCheckedAt: Date.now(), track: {
        ...youtubeTrack, spotifyId: imported.spotifyId, artwork: youtubeThumbnail(youtubeTrack.youtubeId!), tags: ["jazz", "pop", "rock"],
      },
    },
    { ...libraryEntry, track: unrelated },
  ]);
  const merged = data.library![0].track;
  expect(data.player).toEqual({ queue: [merged, unrelated, merged], queueIndex: 2, source: "library" });
  expect(resolveYouTubeId).not.toHaveBeenCalled();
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

it("retries incomplete metadata on the next alarm while keeping partial results and queue references", async () => {
  const track: Track = { id: "ext:example", title: "Track", artist: "Artist", tags: [] };
  const videoId = "abcdefghijk";
  const partial = { ...track, tags: ["pop"] };
  vi.mocked(enrichKeyless).mockRejectedValueOnce(new MetadataError("MusicBrainz", 503, partial));
  vi.mocked(resolveYouTubeId).mockResolvedValueOnce(videoId);
  const { chrome, data } = await startBackground({
    library: [{ ...libraryEntry, track, metaCheckedAt: undefined }],
    player: { queue: [track], queueIndex: 0, source: "library" },
  });
  await vi.waitFor(() => expect(data.library?.[0].track.youtubeId).toBe(videoId));
  expect(data.library?.[0].track).toMatchObject({ id: `yt:${videoId}`, tags: ["pop"] });
  expect(data.library?.[0].metaCheckedAt).toBeUndefined();
  expect(data.player?.queue[0]).toEqual(data.library?.[0].track);
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.waitFor(() => expect(data.library?.[0].metaCheckedAt).toEqual(expect.any(Number)));
  expect(enrichKeyless).toHaveBeenCalledTimes(2);
  expect(resolveYouTubeId).toHaveBeenCalledOnce();
});

it("keeps a no-match retryable until metadata succeeds and searches the corrected identity", async () => {
  const track: Track = { id: "ext:temporary", title: "Uncorrected", artist: "Artist", tags: [] };
  vi.mocked(enrichKeyless).mockRejectedValueOnce(new MetadataError("iTunes", 503));
  const { chrome, data } = await startBackground({
    library: [{ ...libraryEntry, track, metaCheckedAt: undefined }],
  });
  await vi.waitFor(() => expect(resolveYouTubeId).toHaveBeenCalledOnce());
  await vi.advanceTimersByTimeAsync(0);
  expect(data.library?.[0].metaCheckedAt).toBeUndefined();
  expect(data.library?.[0].youtubeLookup).toBeUndefined();

  vi.mocked(enrichKeyless).mockResolvedValueOnce({ ...track, title: "Official title" });
  vi.mocked(resolveYouTubeId).mockResolvedValueOnce("abcdefghijk");
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.waitFor(() => expect(data.library?.[0].track.youtubeId).toBe("abcdefghijk"));
  expect(resolveYouTubeId).toHaveBeenLastCalledWith("Artist", "Official title");
  expect(data.library?.[0].metaCheckedAt).toEqual(expect.any(Number));
});

it.each(["title", "artist"] as const)("reopens a completed no-match when enrichment changes %s", async (field) => {
  const track: Track = { id: "ext:corrected", title: "Track", artist: "Artist", tags: [] };
  const { dashboard, data } = await startBackground({
    library: [{ ...libraryEntry, track, youtubeLookup: "not-found" }],
  });
  const corrected = { ...track, [field]: "Official value" };
  vi.mocked(enrichKeyless).mockResolvedValueOnce(corrected);
  vi.mocked(resolveYouTubeId).mockResolvedValueOnce("abcdefghijk");
  expect(await dashboard({ type: "enrich", trackId: track.id })).toEqual({ ok: true });
  expect(resolveYouTubeId).toHaveBeenCalledOnce();
  expect(resolveYouTubeId).toHaveBeenCalledWith(corrected.artist, corrected.title);
  expect(data.library?.[0].track.youtubeId).toBe("abcdefghijk");
  expect(data.library?.[0].youtubeLookup).toBeUndefined();
});

it("drops a no-match inherited by a merge whose corrected identity still has incomplete metadata", async () => {
  const track: Track = { id: "ext:partial", title: "Uncorrected", artist: "Artist", tags: [] };
  const corrected = { ...track, title: "Official title" };
  vi.mocked(enrichKeyless).mockRejectedValueOnce(new MetadataError("MusicBrainz", 503, corrected));
  const { chrome, data } = await startBackground({ library: [
    { ...libraryEntry, track: { ...corrected, id: "ext:existing" }, youtubeLookup: "not-found" },
    { ...libraryEntry, track, addedAt: 3, metaCheckedAt: undefined },
  ] });
  await vi.waitFor(() => expect(data.library).toHaveLength(1));
  expect(data.library?.[0].youtubeLookup).toBeUndefined();
  expect(data.library?.[0].metaCheckedAt).toBeUndefined();
  vi.mocked(resolveYouTubeId).mockResolvedValueOnce("abcdefghijk");
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.waitFor(() => expect(data.library?.[0].track.youtubeId).toBe("abcdefghijk"));
});

it("retries YouTube lookup on the next due alarm without repeating completed metadata enrichment", async () => {
  const track: Track = { id: "ext:example", title: "Track", artist: "Artist", tags: [] };
  const videoId = "abcdefghijk";
  vi.mocked(enrichKeyless).mockResolvedValueOnce({ ...track, tags: ["pop"] });
  vi.mocked(resolveYouTubeId).mockRejectedValueOnce(new Error("HTTP 503")).mockResolvedValueOnce(videoId);
  const { chrome, data } = await startBackground({
    library: [{ ...libraryEntry, track, metaCheckedAt: undefined }],
    player: { queue: [track], queueIndex: 0, source: "library" },
  });
  await vi.waitFor(() => expect(data.library?.[0]).toMatchObject({
    metaCheckedAt: expect.any(Number), youtubeLookup: { failures: 1, retryAt: expect.any(Number) },
    track: { id: track.id, tags: ["pop"] },
  }));
  const lookup = data.library![0].youtubeLookup;
  if (typeof lookup !== "object") throw new Error("Expected pending YouTube lookup");
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.advanceTimersByTimeAsync(0);
  expect(resolveYouTubeId).toHaveBeenCalledOnce();
  vi.setSystemTime(data.library![0].metaCheckedAt! + 60_000);
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.waitFor(() => expect(data.library?.[0].track.youtubeId).toBe(videoId));
  expect(data.library?.[0].youtubeLookup).toBeUndefined();
  expect(data.player?.queue[0]).toEqual(data.library?.[0].track);
  expect(enrichKeyless).toHaveBeenCalledOnce();
  expect(resolveYouTubeId).toHaveBeenCalledTimes(2);
});

it("backs off repeated transient YouTube failures and stops on a definitive no-match", async () => {
  const track: Track = { id: "ext:legacy", title: "Track", artist: "Artist", tags: [] };
  const failures: number[] = [];
  async function failLookup(): Promise<never> {
    failures.push(Date.now());
    throw new Error("Temporary YouTube search failure");
  }
  vi.mocked(resolveYouTubeId).mockImplementationOnce(failLookup).mockImplementationOnce(failLookup);
  const { chrome, data } = await startBackground({ library: [{ ...libraryEntry, track }] });
  await vi.waitFor(() => expect(data.library?.[0].youtubeLookup).toEqual({ failures: 1, retryAt: failures[0] + 30_000 }));
  vi.setSystemTime(failures[0] + 60_000);
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.waitFor(() => expect(data.library?.[0].youtubeLookup).toEqual({ failures: 2, retryAt: failures[1] + 60_000 }));
  vi.setSystemTime(failures[1] + 30_000);
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.advanceTimersByTimeAsync(0);
  expect(resolveYouTubeId).toHaveBeenCalledTimes(2);
  vi.setSystemTime(failures[1] + 60_000);
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.waitFor(() => expect(data.library?.[0].youtubeLookup).toBe("not-found"));
  vi.setSystemTime(failures[1] + 30 * 60_000);
  chrome.alarms.onAlarm.emit({ name: "metadata-enrichment" });
  await vi.advanceTimersByTimeAsync(0);
  expect(resolveYouTubeId).toHaveBeenCalledTimes(3);
  expect(enrichKeyless).not.toHaveBeenCalled();
});

it("adds a Spotify URL through the dashboard without account authorization and then enriches it", async () => {
  const spotifyId = "0123456789012345678901";
  const entity = { type: "track", name: "Track", artists: [{ name: "Artist" }], duration: 180_000, uri: `spotify:track:${spotifyId}` };
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps: { state: { data: { entity } } } },
  })}</script>`;
  const fetch = vi.fn(async () => new Response(html));
  vi.stubGlobal("fetch", fetch);
  const { dashboard, data } = await startBackground();
  expect(await dashboard({
    type: "library-add", url: `https://open.spotify.com/intl-ja/track/${spotifyId}`, tags: ["ポップ"],
  })).toEqual({ ok: true });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(`https://open.spotify.com/embed/track/${spotifyId}`, expect.any(Object));
  await vi.waitFor(() => expect(data.library?.[0].metaCheckedAt).toEqual(expect.any(Number)));
  expect(data.library?.[0].track).toMatchObject({
    id: `sp:${spotifyId}`, spotifyId, title: "Track", artist: "Artist", durationSec: 180, tags: ["pop"],
  });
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

it("rejects the same song with autoImport off and confirms the retry after enabling it", async () => {
  const { data, dashboard, listen } = await startBackground();
  const event = { eventId: crypto.randomUUID() };
  await dashboard({ type: "settings-update", settings: { autoImport: false } });
  expect(await listen(event)).toEqual({ accepted: false });
  expect(data.library ?? []).toEqual([]);
  await dashboard({ type: "settings-update", settings: { autoImport: true } });
  expect(await listen(event)).toEqual({ accepted: true });
  expect(data.library).toEqual([expect.objectContaining({ plays: 1, source: "Spotify" })]);
  await vi.waitFor(() => expect(data.library?.[0].metaCheckedAt).toEqual(expect.any(Number)));
  await vi.advanceTimersByTimeAsync(0);
});

it("accepts retries without writing another play, including after a worker restart", async () => {
  const session = {};
  const first = await startBackground({ library: [libraryEntry] }, {}, session);
  const event = { eventId: crypto.randomUUID() };
  // The caller may retry before seeing the first response.
  expect(await Promise.all([first.listen(event), first.listen(event)])).toEqual([{ accepted: true }, { accepted: true }]);
  expect(first.data.library?.[0].plays).toBe(1);
  expect(first.chrome.storage.local.set.mock.calls.filter(([patch]) => patch.library)).toHaveLength(1);

  vi.clearAllTimers();
  vi.resetModules();
  const restarted = await startBackground(first.data, {}, session);
  await restarted.dashboard({ type: "settings-update", settings: { autoImport: false } });
  expect(await restarted.listen(event)).toEqual({ accepted: true });
  expect(restarted.data.library?.[0].plays).toBe(1);
  expect(restarted.chrome.storage.local.set.mock.calls.filter(([patch]) => patch.library)).toHaveLength(0);

  await restarted.dashboard({ type: "settings-update", settings: { autoImport: true } });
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
  expect(session).toEqual({ nowPlayingEventIds: [event.eventId] });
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
  expect(data.library).toEqual([{ ...libraryEntry, plays: 1, lastPlayedAt: expect.any(Number) }]);
});

it("imports a new track, retains a valid Spotify ID and applies the sharing default", async () => {
  const spotifyId = "0123456789012345678901";
  const { chrome, data, listen } = await startBackground({ settings: { ...defaultSettings, shareByDefault: true } });
  listen({ spotifyId, artwork: "https://untrusted.example/art.jpg" });
  await vi.waitFor(() => expect(data.library?.[0].metaCheckedAt).toEqual(expect.any(Number)));
  expect(data.library).toEqual([expect.objectContaining({
    track: expect.objectContaining({ id: `sp:${spotifyId}`, spotifyId, artwork: undefined }),
    liked: false, shared: true, plays: 1, source: "Spotify", lastPlayedAt: expect.any(Number),
  })]);
  await vi.waitFor(() => expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
    tracks: [expect.objectContaining({ track: expect.objectContaining({ spotifyId }) })],
  })));
});

it("keeps a new ID-less entry local even when sharing is selected", async () => {
  const { chrome, data, listen } = await startBackground({ settings: { ...defaultSettings, shareByDefault: true } });
  listen({}, "https://music.amazon.co.jp/");
  await vi.waitFor(() => expect(data.library?.[0].metaCheckedAt).toEqual(expect.any(Number)));
  expect(data.library?.[0]).toMatchObject({ track: { id: expect.stringMatching(/^ext:/) }, source: "Amazon Music", shared: true });
  await vi.waitFor(() => expect(chrome.runtime.sendMessage).toHaveBeenCalledTimes(2));
  expect(chrome.runtime.sendMessage.mock.calls.every(([message]) => message.tracks.length === 0)).toBe(true);
});

it("imports a non-player YouTube Music video once at 30 seconds and ignores the player tab and non-Music videos", async () => {
  const owned = { ...youtubeTrack, id: "yt:abcdefghijk", youtubeId: "abcdefghijk", title: "Owned" };
  const { dashboard, data, youtubeTab } = await startBackground({
    player: { queue: [owned], queueIndex: 0, source: "library" },
  }, {}, { playerTabId: 7 });
  const normal = youtubeTab(1);
  const player = youtubeTab(7);
  const other = youtubeTab(8);
  const start = Date.now();
  function tick(second: number) {
    vi.setSystemTime(start + 1000 * second);
    const state = {
      type: "yt-state", videoId: youtubeTrack.youtubeId!, currentTime: second, duration: 180,
      paused: false, ended: false, meta: { title: "Artist - Track - Part Two [MV]", channel: "Artist - Topic", keywords: [], genre: "Music" },
    } as const;
    normal({ ...state, meta: { ...state.meta, keywords: [] } });
    player({ ...state, videoId: owned.youtubeId, meta: { ...state.meta, title: "Owned", keywords: [] } });
    other({ ...state, videoId: "12345678901", meta: { ...state.meta, genre: "Gaming", keywords: [] } });
  }
  for (let second = 0; second < 30; second++) tick(second);
  await dashboard({ type: "settings-update", settings: {} });
  expect(data.library ?? []).toEqual([]);
  for (let second = 30; second <= 33; second++) tick(second);
  await dashboard({ type: "settings-update", settings: {} });
  expect(data.library).toEqual([expect.objectContaining({
    track: expect.objectContaining({ id: youtubeTrack.id, title: "Track - Part Two", artist: "Artist" }),
    plays: 1, source: "YouTube",
  })]);
  await vi.waitFor(() => expect(enrichKeyless).toHaveBeenCalledWith(
    expect.objectContaining({ id: youtubeTrack.id, title: "Track - Part Two", artist: "Artist" }), expect.any(Object),
  ));
});
