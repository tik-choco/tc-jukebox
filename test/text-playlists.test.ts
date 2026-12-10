import { afterEach, describe, expect, it, vi } from "vitest";
import { createProvider, emptyLlmConfig, patchProvider, setDefaultModel } from "@tik-choco/mistai/llm-config";
import { createAiQueue } from "../src/background/ai-queue";
import { createPlaylistManager } from "../src/background/playlists";
import { createTextPlaylistManager } from "../src/background/text-playlists";
import { aiTarget } from "../src/shared/ai-consent";
import { AI_TASKS, emptyAiLocalSettings, migrateAiSettings, resolveAiTarget } from "../src/shared/ai-config";
import type { AiMessage } from "../src/shared/ai-config";
import { CONSENT_VERSION } from "../src/shared/consent";
import { emptyPlaylists } from "../src/shared/playlists";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";
import type { TextPlaylistAiResponse } from "../src/shared/text-playlist";
import type { LibraryEntry } from "../src/core/types";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const entry = (index: number, extra: Partial<LibraryEntry> = {}): LibraryEntry => ({
  track: { id: `yt:dummyVid${String(index).padStart(3, "0")}`, youtubeId: `dummyVid${String(index).padStart(3, "0")}`,
    title: `Song ${index}`, artist: `Artist ${index}`, tags: ["jazz"] },
  liked: true, disliked: false, plays: 4321, skips: 0, addedAt: 1_700_000_000_000 + index, lastPlayedAt: 1_700_000_500_000, shared: true, ...extra,
});

function fixture(options: { consent?: boolean; library?: LibraryEntry[] } = {}) {
  const ai = emptyLlmConfig();
  const provider = createProvider(ai, "Dummy");
  patchProvider(ai, provider, { baseUrl: "https://ai.example.invalid/v1", apiKey: "dummy-key", models: ["dummy-model"] });
  setDefaultModel(ai, { providerId: provider, model: "dummy-model" });
  const settings = { ...defaultSettings, ai, aiLocal: emptyAiLocalSettings() };
  const target = aiTarget(resolveAiTarget(settings, "playlist")!);
  const data = {
    settings, library: options.library ?? [entry(1), entry(2), entry(3)], playlists: emptyPlaylists(), mixes: [], mixTracks: {},
    consent: { version: CONSENT_VERSION, decidedAt: 1, global: "off", autoImport: false, allSites: false },
    ...(options.consent === false ? {} : { aiConsent: { at: 1, target } }),
  } as unknown as LocalData;
  const save = vi.fn(async (patch: Partial<LocalData>) => { Object.assign(data, patch); });
  const run = async <T>(task: () => Promise<T>) => task();
  const playlists = createPlaylistManager({ run, save, getData: () => data });
  return { data, target, save, run, playlists };
}

function generateRequest(f: ReturnType<typeof fixture>, patch: Record<string, unknown> = {}) {
  return { type: "text-playlist-generate" as const, requestId: "dummy-request-1", input: "late night jazz", count: 2,
    consentTarget: f.target, aiRevision: f.data.settings.ai.updatedAt, libraryCount: f.data.library.length, sentCount: f.data.library.length, ...patch };
}

describe("text playlist task", () => {
  it("is a configurable AI task that falls back to the default destination", () => {
    expect(AI_TASKS.map(task => task.id)).toContain("playlist");
    const { data } = fixture();
    expect(resolveAiTarget(data.settings, "playlist")).toEqual(resolveAiTarget(data.settings));
  });
});

describe("text playlist manager", () => {
  type RequestAi = (messages: AiMessage[], parse: (content: string) => TextPlaylistAiResponse | undefined, signal: AbortSignal,
    confirmed: { consentTarget: string; aiRevision: string }) => Promise<TextPlaylistAiResponse>;
  function manager(f: ReturnType<typeof fixture>, requestAi = vi.fn<RequestAi>(async (_messages, parse) =>
    parse(JSON.stringify({ title: "Night", description: "Calm jazz", order: [2, 1] }))!), timeoutMs?: number) {
    return { requestAi, textPlaylists: createTextPlaylistManager({ run: f.run, getData: () => f.data, requestAi, createPlaylist: f.playlists.handle, timeoutMs }) };
  }

  it("sends only the request and track text, and never stores the request", async () => {
    const f = fixture();
    const { requestAi, textPlaylists } = manager(f);
    const reply = await textPlaylists.handle(generateRequest(f));
    expect(reply).toMatchObject({ ok: true, title: "Night", description: "Calm jazz" });
    expect((reply as { tracks: { id: string }[] }).tracks.map(track => track.id)).toEqual(["yt:dummyVid002", "yt:dummyVid001"]);
    const prompt = requestAi.mock.calls[0][0][0].content;
    expect(prompt).toContain('"request":"late night jazz"');
    for (const secret of ["dummyVid", "4321", "1700000", "dummy-key"]) expect(prompt).not.toContain(secret);
    expect(prompt).toContain('"Japanese (ja)"');
    expect(requestAi.mock.calls[0][3]).toEqual({ consentTarget: f.target, aiRevision: f.data.settings.ai.updatedAt });
    expect(f.save).not.toHaveBeenCalled();
    expect(JSON.stringify(f.data)).not.toContain("late night jazz");
  });

  it("refuses without consent, after a destination change or when the library changed", async () => {
    const unconsented = fixture({ consent: false });
    const first = manager(unconsented);
    await expect(first.textPlaylists.handle(generateRequest(unconsented))).rejects.toMatchObject({ code: "errTextPlaylistConsentRequired" });
    const f = fixture();
    const { requestAi, textPlaylists } = manager(f);
    await expect(textPlaylists.handle(generateRequest(f, { consentTarget: "dummy-other" })))
      .rejects.toMatchObject({ code: "aiSongsTheEndpointChangedDuringConfirmationPleaseTryAgain" });
    await expect(textPlaylists.handle(generateRequest(f, { aiRevision: "dummy-revision" })))
      .rejects.toMatchObject({ code: "aiSongsTheEndpointChangedDuringConfirmationPleaseTryAgain" });
    await expect(textPlaylists.handle(generateRequest(f, { sentCount: 2 }))).rejects.toMatchObject({ code: "errTextPlaylistLibraryChanged" });
    await expect(textPlaylists.handle(generateRequest(f, { input: "x".repeat(501) }))).rejects.toMatchObject({ code: "errTextPlaylistInvalidRequest" });
    await expect(textPlaylists.handle(generateRequest(f, { input: " \n " }))).rejects.toMatchObject({ code: "errTextPlaylistEmptyInput" });
    await expect(textPlaylists.handle(generateRequest(f, { count: 51 }))).rejects.toMatchObject({ code: "errTextPlaylistInvalidRequest" });
    expect(requestAi).not.toHaveBeenCalled();
  });

  it("refuses a second request while one is running and cancels promptly", async () => {
    const f = fixture();
    let signal: AbortSignal | undefined;
    const requestAi = vi.fn((_messages: AiMessage[], _parse: unknown, value: AbortSignal) => { signal = value; return new Promise<TextPlaylistAiResponse>(() => {}); });
    const { textPlaylists } = manager(f, requestAi);
    const running = textPlaylists.handle(generateRequest(f));
    await vi.waitFor(() => expect(requestAi).toHaveBeenCalledOnce());
    await expect(textPlaylists.handle(generateRequest(f, { requestId: "dummy-request-2" }))).rejects.toMatchObject({ code: "errTextPlaylistBusy" });
    await textPlaylists.handle({ type: "text-playlist-cancel", requestId: "dummy-other" });
    expect(signal!.aborted).toBe(false);
    await textPlaylists.handle({ type: "text-playlist-cancel", requestId: "dummy-request-1" });
    await expect(running).rejects.toMatchObject({ code: "errTextPlaylistCanceled" });
    expect(signal!.aborted).toBe(true);
    expect(requestAi).toHaveBeenCalledOnce();
    expect(textPlaylists.isActive()).toBe(false);
  });

  it("times out", async () => {
    const f = fixture();
    const { textPlaylists } = manager(f, vi.fn(() => new Promise<TextPlaylistAiResponse>(() => {})), 20);
    await expect(textPlaylists.handle(generateRequest(f))).rejects.toMatchObject({ code: "errTextPlaylistTimedOut" });
    expect(textPlaylists.isActive()).toBe(false);
  });

  it("passes AI failures through", async () => {
    const f = fixture();
    const failure = Object.assign(new Error("errTextPlaylistResponseInvalid"), { code: "errTextPlaylistResponseInvalid" });
    const { textPlaylists } = manager(f, vi.fn(async () => { throw failure; }));
    await expect(textPlaylists.handle(generateRequest(f))).rejects.toBe(failure);
  });

  it("checks the library again on save and stores the description", async () => {
    const f = fixture();
    const { textPlaylists } = manager(f);
    const tracks = f.data.library.map(item => item.track);
    f.data.library = [f.data.library[0], { ...f.data.library[2], disliked: true }];
    const reply = await textPlaylists.handle({ type: "text-playlist-save", name: "  ", description: "Calm jazz", tracks });
    expect(reply).toMatchObject({ ok: true, dropped: 2 });
    const saved = Object.values(f.data.playlists.items);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: "文章から作ったプレイリスト", description: "Calm jazz" });
    expect(saved[0].tracks.map(track => track.id)).toEqual(["yt:dummyVid001"]);
    f.data.library = [];
    await expect(textPlaylists.handle({ type: "text-playlist-save", name: "Night", description: "", tracks }))
      .rejects.toMatchObject({ code: "errTextPlaylistNoTracks" });
    expect(Object.values(f.data.playlists.items)).toHaveLength(1);
  });
});

describe("AI queue playlist requests", () => {
  function queueFixture(content: string | (() => Response), room = false) {
    const f = fixture();
    if (room) {
      f.data.settings = { ...f.data.settings, ai: migrateAiSettings({ mode: "room", roomId: "dummy-ai-room", model: "dummy-model" }) };
      f.data.aiConsent = { at: 1, target: aiTarget(resolveAiTarget(f.data.settings, "playlist")!) };
      f.data.nodeId = "dummy-node";
      f.data.aiStatus = { providers: [], rooms: { "dummy-ai-room": { roomStatus: "online", providers: [{ peerId: "dummy-peer", models: ["dummy-model"] }] } } } as unknown as LocalData["aiStatus"];
    }
    const queue = createAiQueue({ run: f.run, getData: () => f.data, getGeneration: () => 0, save: f.save,
      metadataAllowed: () => true, findCurrent: () => undefined, apply: vi.fn(), getMetadataDeps: vi.fn() });
    const fetchImpl = vi.fn<typeof fetch>(async () => typeof content === "function" ? content() : Response.json({ choices: [{ message: { content } }] }));
    const sendMessage = vi.fn(async () => ({ ok: true, content }));
    vi.stubGlobal("fetch", fetchImpl);
    vi.stubGlobal("chrome", { permissions: { contains: vi.fn().mockResolvedValue(true) }, runtime: { sendMessage },
      storage: { local: { get: vi.fn(async () => ({})) } } });
    const ask = (signal = new AbortController().signal, confirmed = { consentTarget: aiTarget(resolveAiTarget(f.data.settings, "playlist")!), aiRevision: f.data.settings.ai.updatedAt }) =>
      queue.requestPlaylist(messages, parse, signal, confirmed);
    return { ...f, queue, fetchImpl, sendMessage, ask };
  }
  const parse = (content: string) => content === "ok" ? { title: "", description: "", order: [1] } : undefined;
  const messages = [{ role: "user" as const, content: "dummy prompt" }];

  it("returns parsed replies and records the rate limit slot", async () => {
    const f = queueFixture("ok");
    await expect(f.ask()).resolves.toEqual({ title: "", description: "", order: [1] });
    expect(f.data.aiRequestTimes).toHaveLength(1);
    expect(JSON.parse(f.fetchImpl.mock.calls[0][1]!.body as string).messages).toEqual(messages);
  });

  it("fails on unreadable, too long or rate-limited replies", async () => {
    await expect(queueFixture("not a playlist").ask()).rejects.toMatchObject({ code: "errTextPlaylistResponseInvalid" });
    await expect(queueFixture("x".repeat(70_000)).ask()).rejects.toMatchObject({ code: "UPSTREAM_BAD_RESPONSE" });
    const limited = queueFixture("ok");
    limited.data.aiRequestTimes = Array.from({ length: 60 }, () => Date.now() - 1000);
    await expect(limited.ask()).rejects.toMatchObject({ code: "errAiHourlyLimit" });
    expect(limited.fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects a room reply over 64KB", async () => {
    const f = queueFixture("x".repeat(70_000), true);
    await expect(f.ask()).rejects.toMatchObject({ code: "errTextPlaylistResponseTooLong" });
    expect(f.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "ai-request", task: "playlist", roomId: "dummy-ai-room" }));
    expect(f.fetchImpl).not.toHaveBeenCalled();
    await expect(queueFixture("ok", true).ask()).resolves.toEqual({ title: "", description: "", order: [1] });
  });

  it("does not send without consent and reports cancellation", async () => {
    const unconsented = queueFixture("ok");
    delete unconsented.data.aiConsent;
    await expect(unconsented.ask()).rejects.toMatchObject({ code: "errTextPlaylistConsentRequired" });
    expect(unconsented.fetchImpl).not.toHaveBeenCalled();
    const f = queueFixture("ok");
    const controller = new AbortController();
    controller.abort();
    await expect(f.ask(controller.signal)).rejects.toMatchObject({ code: "errTextPlaylistCanceled" });
    expect(f.fetchImpl).not.toHaveBeenCalled();
  });

  it("tells a settings change apart from the listener's cancel", async () => {
    const changed = "aiSongsTheEndpointChangedDuringConfirmationPleaseTryAgain";
    const stale = queueFixture("ok");
    await expect(stale.ask(undefined, { consentTarget: "dummy-other", aiRevision: stale.data.settings.ai.updatedAt })).rejects.toMatchObject({ code: changed });
    await expect(stale.ask(undefined, { consentTarget: stale.target, aiRevision: "dummy-old-revision" })).rejects.toMatchObject({ code: changed });
    expect(stale.fetchImpl).not.toHaveBeenCalled();
    const f = queueFixture(() => { f.queue.cancel(); return Response.json({ choices: [{ message: { content: "ok" } }] }); });
    await expect(f.ask()).rejects.toMatchObject({ code: changed });
    const revised = queueFixture(() => {
      revised.data.settings = { ...revised.data.settings, ai: { ...revised.data.settings.ai, updatedAt: "dummy-new-revision" } };
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    });
    await expect(revised.ask()).rejects.toMatchObject({ code: changed });
  });
});

describe("text playlist dashboard port", () => {
  function fakePort(name: string) {
    const listeners: (() => void)[] = [];
    return { name, disconnect: vi.fn(), onDisconnect: { addListener: (listener: () => void) => listeners.push(listener) },
      drop: () => listeners.forEach(listener => listener()) };
  }

  it("cancels the running request when the dashboard port drops", async () => {
    const f = fixture();
    let signal: AbortSignal | undefined;
    const textPlaylists = createTextPlaylistManager({ run: f.run, getData: () => f.data, createPlaylist: f.playlists.handle,
      requestAi: vi.fn((_messages, _parse, value: AbortSignal) => { signal = value; return new Promise<TextPlaylistAiResponse>(() => {}); }) });
    const port = fakePort("text-playlist:dummy-request-1");
    expect(textPlaylists.watchPort(port as unknown as chrome.runtime.Port)).toBe(true);
    const running = textPlaylists.handle(generateRequest(f));
    await vi.waitFor(() => expect(signal).toBeDefined());
    port.drop();
    await expect(running).rejects.toMatchObject({ code: "errTextPlaylistCanceled" });
    expect(signal!.aborted).toBe(true);
    expect(textPlaylists.watchPort(fakePort("global-ai-catalog") as unknown as chrome.runtime.Port)).toBe(false);
    const invalid = fakePort("text-playlist:../bad id");
    expect(textPlaylists.watchPort(invalid as unknown as chrome.runtime.Port)).toBe(true);
    expect(invalid.disconnect).toHaveBeenCalled();
  });

  it("refuses a request whose port already dropped", async () => {
    const f = fixture();
    const requestAi = vi.fn();
    const textPlaylists = createTextPlaylistManager({ run: f.run, getData: () => f.data, createPlaylist: f.playlists.handle, requestAi });
    const port = fakePort("text-playlist:dummy-request-1");
    textPlaylists.watchPort(port as unknown as chrome.runtime.Port);
    port.drop();
    await expect(textPlaylists.handle(generateRequest(f))).rejects.toMatchObject({ code: "errTextPlaylistCanceled" });
    expect(requestAi).not.toHaveBeenCalled();
  });
});
