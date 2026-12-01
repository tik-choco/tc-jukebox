import { afterEach, expect, it, vi } from "vitest";
import { createLyricsService } from "../src/background/lyrics";
import { LYRICS_TTL, pruneLyricsCache } from "../src/shared/lyrics-cache";
import { closestLyrics, validateLyrics } from "../src/shared/lyrics-response";
import { LYRICS_ORIGIN } from "../src/shared/lyrics-types";
import type { PlayerView } from "../src/shared/messages";

const track = { id: "yt:dummy", title: "Dummy song", artist: "Dummy artist", album: "Dummy album", tags: [], durationSec: 120 };
const view = { current: { track }, duration: 120 } as unknown as PlayerView;
const response = { trackName: track.title, artistName: track.artist, duration: 120,
  syncedLyrics: "[00:01.00]Dummy first\n[00:02.00]Dummy second", plainLyrics: "Dummy first\nDummy second" };
function fixture() {
  const data: Record<string, unknown> = {};
  const storage = {
    get: vi.fn(async (key: string | string[]) => Object.fromEntries((Array.isArray(key) ? key : [key]).map(key => [key, data[key]]))),
    set: vi.fn(async (patch: Record<string, unknown>) => { Object.assign(data, patch); }),
    remove: vi.fn(async (keys: string | string[]) => { for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key]; }),
  };
  const permissions = { contains: vi.fn(async () => true) };
  const fetchImpl = vi.fn(async () => Response.json(response));
  let clock = 100;
  const sleep = vi.fn(async (ms: number) => { clock += ms; });
  let current = track.id;
  const service = createLyricsService({ storage: storage as unknown as chrome.storage.StorageArea,
    permissions, fetchImpl, version: "1.2.3", now: () => clock, sleep, isCurrent: id => current === id });
  const enable = () => service.consent({ target: "background", type: "lyrics-consent", enabled: true, confirmed: true });
  return { data, storage, permissions, fetchImpl, service, enable, sleep, setCurrent: (id: string) => { current = id; } };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("defaults off and requires explicit consent and optional permission", async () => {
  const f = fixture();
  expect(await f.service.enabled()).toBe(false);
  expect(await f.service.get(view)).toEqual({ status: "disabled" });
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(await f.service.consent({ target: "background", type: "lyrics-consent", enabled: true })).toMatchObject({ ok: false });
  f.permissions.contains.mockResolvedValue(false);
  expect(await f.enable()).toMatchObject({ ok: false });
  expect(await f.service.enabled()).toBe(false);
  expect(f.permissions.contains).toHaveBeenCalledWith({ origins: [LYRICS_ORIGIN] });
});

it("requires renewed consent before fetching with an old enabled record", async () => {
  const f = fixture();
  f.data.lyricsConsent = { version: 1, decidedAt: 99, enabled: false };
  expect(await f.service.state()).toEqual({ enabled: false });
  f.data.lyricsConsent = { version: 1, decidedAt: 99, enabled: true };
  expect(await f.service.state()).toEqual({ enabled: false, needsReconfirmation: true });
  expect(await f.service.get(view)).toEqual({ status: "disabled" });
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(await f.service.consent({ target: "background", type: "lyrics-consent", enabled: true })).toMatchObject({ ok: false });
  expect(await f.enable()).toEqual({ ok: true });
  expect(f.data.lyricsConsent).toEqual({ version: 2, decidedAt: 100, enabled: true });
  expect(await f.service.state()).toEqual({ enabled: true });
  expect(await f.service.get(view)).toMatchObject({ status: "ready" });
  expect(f.fetchImpl).toHaveBeenCalledOnce();
});

it("sends only four song metadata fields with the client header and uses local cache", async () => {
  const f = fixture();
  await f.enable();
  expect(f.data.lyricsConsent).toEqual({ version: 2, decidedAt: 100, enabled: true });
  expect(await f.service.get(view)).toMatchObject({ status: "ready" });
  await f.service.get(view);
  expect(f.fetchImpl).toHaveBeenCalledOnce();
  const [url, init] = f.fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
  expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ track_name: track.title, artist_name: track.artist,
    album_name: track.album, duration: "120" });
  expect(init.headers).toEqual({ "Lrclib-Client": "TC Jukebox (1.2.3; https://github.com/tik-choco/tc-jukebox)" });
  expect(init).toMatchObject({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
});

it("returns fetched lyrics when the browser rejects the cache write for exceeding quota", async () => {
  const f = fixture(); await f.enable();
  f.storage.set.mockRejectedValueOnce(new Error("QUOTA_BYTES quota exceeded"));
  expect(await f.service.get(view)).toMatchObject({ status: "ready", lyrics: { plainLyrics: response.plainLyrics } });
  expect(f.data.lyricsCache).toBeUndefined();
  expect(f.storage.remove).not.toHaveBeenCalled();
  expect(await f.service.get(view)).toMatchObject({ status: "ready" });
  expect(f.data.lyricsCache).toBeDefined();
});

it("propagates non-quota lyrics cache write errors", async () => {
  const f = fixture(); await f.enable();
  const error = new Error("storage unavailable");
  f.storage.set.mockRejectedValueOnce(error);
  await expect(f.service.get(view)).rejects.toBe(error);
});

it("blocks local AI, friend AI, GLOBAL preview and missing duration", async () => {
  const f = fixture(); await f.enable();
  for (const current of [{ ...track, localAudioId: "f:dummy" }, { ...track, id: `ai:${"a".repeat(64)}` },
    { ...track, durationSec: undefined }]) {
    expect(await f.service.get({ ...view, current: { ...view.current!, track: current }, duration: 0 })).toEqual({ status: "unavailable" });
  }
  expect(await f.service.get({ ...view, preview: { title: "Dummy", playing: true, position: 0, duration: 120, loading: false } })).toEqual({ status: "unavailable" });
  expect(f.fetchImpl).not.toHaveBeenCalled();
});

it("falls back get then search, enforces duration tolerance and serial request spacing", async () => {
  const f = fixture(); await f.enable();
  f.fetchImpl.mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json([{ ...response, duration: 123 }, { ...response, duration: 122, plainLyrics: "Dummy closest" }]));
  expect(await f.service.get(view)).toMatchObject({ status: "ready", lyrics: { plainLyrics: "Dummy closest" } });
  const calls = f.fetchImpl.mock.calls as unknown as [string, RequestInit][];
  expect(calls.map(([url]) => new URL(url).pathname)).toEqual(["/api/get", "/api/search"]);
  expect(new URL(calls[1][0]).searchParams.has("duration")).toBe(false);
  expect(f.sleep).toHaveBeenCalledWith(1000);
  expect(closestLyrics([{ ...response, duration: 123 }], track.title, track.artist, 120)).toBeUndefined();
});

it("stops active and queued requests on disable, revoked permission or erase", async () => {
  const f = fixture(); await f.enable();
  let signal: AbortSignal | undefined;
  let finish!: (value: Response) => void;
  f.fetchImpl.mockImplementation((_url?: unknown, init?: RequestInit) => {
    signal = init?.signal as AbortSignal;
    return new Promise(resolve => { finish = resolve; });
  });
  const active = f.service.get(view);
  await vi.waitFor(() => expect(f.fetchImpl).toHaveBeenCalledOnce());
  await f.service.consent({ target: "background", type: "lyrics-consent", enabled: false });
  expect(signal?.aborted).toBe(true);
  finish(Response.json(response));
  expect(await active).toEqual({ status: "disabled" });
  expect(await f.service.get(view)).toEqual({ status: "disabled" });
  await f.enable(); f.permissions.contains.mockResolvedValue(false);
  expect(await f.service.get(view)).toEqual({ status: "disabled" });
  f.permissions.contains.mockResolvedValue(true);
  await f.service.clear();
  expect(f.data.lyricsConsent).toBeUndefined(); expect(f.data.lyricsCache).toBeUndefined();
  expect(f.fetchImpl).toHaveBeenCalledOnce();
});

it("does not send a stale search after the track changes", async () => {
  const f = fixture(); await f.enable();
  f.fetchImpl.mockImplementation(async () => { f.setCurrent("different"); return new Response(null, { status: 404 }); });
  expect(await f.service.get(view)).toEqual({ status: "unavailable" });
  expect(f.fetchImpl).toHaveBeenCalledOnce();
  expect(f.data.lyricsCache).toBeUndefined();
});

it("times out at eight seconds and rejects malformed, oversized or invalid LRC responses", async () => {
  const f = fixture(); await f.enable();
  const timeout = new AbortController();
  const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
  let signal: AbortSignal | undefined;
  f.fetchImpl.mockImplementation((_url?: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
    signal = init?.signal as AbortSignal;
    signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
  }));
  const result = f.service.get(view);
  await vi.waitFor(() => expect(signal).toBeDefined());
  expect(signal?.aborted).toBe(false);
  expect(timeoutSpy).toHaveBeenCalledWith(8000);
  timeout.abort();
  expect(await result).toEqual({ status: "not-found" });
  for (const invalid of [null, [], { ...response, duration: "120" }, { ...response, syncedLyrics: "[00:99.00]Dummy" },
    { ...response, syncedLyrics: "[00:01.00][00:99.00]Dummy" },
    { ...response, plainLyrics: "x".repeat(65537) }, { ...response, plainLyrics: "仮".repeat(22000) }]) expect(validateLyrics(invalid)).toBeUndefined();
});

it("prunes cache to 200 tracks, 30 days and a bounded storage size", () => {
  const now = LYRICS_TTL + 10;
  const entries = Object.fromEntries(Array.from({ length: 220 }, (_, i) => [String(i), { at: now - i, result: { status: "not-found" } }]));
  entries.expired = { at: 1, result: { status: "not-found" } };
  const cache = pruneLyricsCache(entries, now);
  expect(Object.keys(cache)).toHaveLength(200);
  expect(cache.expired).toBeUndefined();
  expect(JSON.stringify(cache).length * 2).toBeLessThan(3_000_000);
});
