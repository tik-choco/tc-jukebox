import { afterEach, describe, expect, it, vi } from "vitest";
import { createProvider, emptyLlmConfig, patchProvider, setDefaultModel } from "@tik-choco/mistai/llm-config";
import { createAiQueue } from "../src/background/ai-queue";
import { createLyricsTranslationManager } from "../src/background/lyrics-translation";
import type { LyricsTranslationCurrent } from "../src/background/lyrics-translation";
import { aiTarget } from "../src/shared/ai-consent";
import { AI_TASKS, emptyAiLocalSettings, resolveAiTarget } from "../src/shared/ai-config";
import type { AiMessage } from "../src/shared/ai-config";
import { CONSENT_VERSION } from "../src/shared/consent";
import { createLyricsTranslationCache } from "../src/shared/lyrics-translation-cache";
import type { LyricsTranslationStorage } from "../src/shared/lyrics-translation-cache";
import type { LyricsTranslationLine } from "../src/shared/lyrics-translation";
import type { LyricsData, LyricsTranslationConfirm } from "../src/shared/lyrics-types";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";
import type { Track } from "../src/core/types";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const track: Track = { id: "yt:dummyVid001", youtubeId: "dummyVid001", title: "Dummy Title", artist: "Dummy Artist", tags: [] };
const synced: LyricsData = { syncedLyrics: "[00:01]Dummy first\n[00:02]\n[00:03]Dummy second\n[00:04]Dummy first" };

function memoryStorage() {
  const stored: Record<string, unknown> = {};
  const storage: LyricsTranslationStorage = {
    get: async key => (Object.hasOwn(stored, key) ? { [key]: structuredClone(stored[key]) } : {}),
    set: async items => { Object.assign(stored, structuredClone(items)); },
    remove: async keys => { for (const key of [keys].flat()) delete stored[key]; },
  };
  return { stored, storage };
}

type RequestAi = (messages: AiMessage[], parse: (content: string) => LyricsTranslationLine[] | undefined, signal: AbortSignal,
  confirmed: { consentTarget: string; aiRevision: string }) => Promise<LyricsTranslationLine[]>;

function fixture(options: { enabled?: boolean; consent?: boolean; ai?: boolean; current?: Partial<LyricsTranslationCurrent>;
  reply?: string; requestAi?: RequestAi; timeoutMs?: number } = {}) {
  const ai = emptyLlmConfig();
  if (options.ai !== false) {
    const provider = createProvider(ai, "Dummy");
    patchProvider(ai, provider, { baseUrl: "https://ai.example.invalid/v1", apiKey: "dummy-key", models: ["dummy-model"] });
    setDefaultModel(ai, { providerId: provider, model: "dummy-model" });
  }
  const settings = { ...defaultSettings, ai, aiLocal: emptyAiLocalSettings(), lyricsTranslationEnabled: options.enabled !== false };
  const resolved = resolveAiTarget(settings, "lyrics");
  const target = resolved ? aiTarget(resolved) : "";
  const data = {
    settings, library: [],
    consent: { version: CONSENT_VERSION, decidedAt: 1, global: "off", autoImport: false, allSites: false },
    ...(options.consent === false || !resolved ? {} : { aiConsent: { at: 1, target } }),
  } as unknown as LocalData;
  const current: LyricsTranslationCurrent = { track, preview: false, lyrics: synced, ...options.current };
  const state = { current, playing: track.id };
  const { stored, storage } = memoryStorage();
  const cache = createLyricsTranslationCache({ storage });
  const reply = options.reply ?? JSON.stringify({ lines: [{ i: 0, t: "最初", r: "さいしょ" }, { i: 1, t: "二番目" }] });
  const requestAi = vi.fn<RequestAi>(options.requestAi ?? (async (_messages, parse) => parse(reply)!));
  const manager = createLyricsTranslationManager({
    getData: () => data, current: async () => state.current, isCurrent: id => id === state.playing,
    requestAi, cache, language: () => "ja", timeoutMs: options.timeoutMs,
  });
  return { data, target, state, stored, cache, requestAi, manager };
}

async function confirmed(f: ReturnType<typeof fixture>) {
  const reply = await f.manager.handle({ target: "background", type: "lyrics-translation-state" });
  if (!("confirm" in reply)) throw new Error("expected a confirmation");
  return reply as { key: string; confirm: LyricsTranslationConfirm };
}

function startRequest(state: { key: string; confirm: LyricsTranslationConfirm }, requestId = "dummy-request-1") {
  return { target: "background" as const, type: "lyrics-translation-start" as const, requestId, key: state.key,
    consentTarget: state.confirm.consentTarget, aiRevision: state.confirm.aiRevision };
}

describe("lyrics translation task", () => {
  it("is a configurable AI task", () => {
    expect(AI_TASKS.map(task => task.id)).toContain("lyrics");
    const { data } = fixture();
    expect(resolveAiTarget(data.settings, "lyrics")).toEqual(resolveAiTarget(data.settings));
  });
});

describe("lyrics translation manager", () => {
  const unavailable = { available: false };
  it.each([
    ["the setting is off", { enabled: false }],
    ["AI has no destination", { ai: false }],
    ["AI sending is not approved", { consent: false }],
    ["the track is an AI song", { current: { track: { ...track, localAudioId: "dummy-audio" } } }],
    ["a preview is playing", { current: { preview: true } }],
    ["there are no lyrics", { current: { lyrics: undefined } }],
    ["the lyrics have no words", { current: { lyrics: { plainLyrics: "♪\n\n..." } } }],
  ])("is unavailable when %s", async (_name, options) => {
    const f = fixture(options);
    expect(await f.manager.handle({ target: "background", type: "lyrics-translation-state" })).toEqual(unavailable);
    await expect(f.manager.handle({ ...startRequest({ key: "x".repeat(64), confirm: { consentTarget: f.target || "x", aiRevision: "x" } as LyricsTranslationConfirm }) }))
      .rejects.toMatchObject({ code: "errLyricsTranslationUnavailable" });
    expect(f.requestAi).not.toHaveBeenCalled();
  });

  it("describes the send without the title or artist, then sends only the lyric lines and caches the result", async () => {
    const f = fixture();
    const state = await confirmed(f);
    expect(state).toMatchObject({ available: true, trackId: track.id, count: 4, confirm: {
      mode: "http", destination: "https://ai.example.invalid/v1", model: "dummy-model", apiKey: true, consentTarget: f.target,
      aiRevision: f.data.settings.ai.updatedAt, lines: 2, characters: "Dummy first".length + "Dummy second".length } });
    expect(state.confirm.reading).toBeUndefined();
    const result = await f.manager.handle(startRequest(state));
    expect(result).toEqual({ ok: true, requestId: "dummy-request-1", trackId: track.id, key: state.key, count: 4,
      lines: [{ t: "最初", r: "さいしょ" }, {}, { t: "二番目" }, { t: "最初", r: "さいしょ" }] });
    const messages = f.requestAi.mock.calls[0][0];
    const sent = JSON.stringify(messages);
    expect(sent).toContain("Dummy first");
    for (const secret of ["Dummy Title", "Dummy Artist", "dummyVid001", "dummy-key"]) expect(sent).not.toContain(secret);
    expect(f.requestAi.mock.calls[0][3]).toEqual({ consentTarget: f.target, aiRevision: f.data.settings.ai.updatedAt });
    // The cache keeps the results but never the original lyrics.
    expect(JSON.stringify(f.stored)).toContain("二番目");
    expect(JSON.stringify(f.stored)).not.toContain("Dummy first");
  });

  it("answers from the cache without a request and without a review", async () => {
    const f = fixture();
    const state = await confirmed(f);
    await f.cache.put(state.key, [{ i: 1, t: "二番目" }]);
    expect(await f.manager.handle({ target: "background", type: "lyrics-translation-state" }))
      .toEqual({ available: true, trackId: track.id, key: state.key, count: 4, lines: [{}, {}, { t: "二番目" }, {}] });
    expect(await f.manager.handle(startRequest(state))).toMatchObject({ ok: true, lines: [{}, {}, { t: "二番目" }, {}] });
    expect(f.requestAi).not.toHaveBeenCalled();
  });

  it("maps plain lyrics to their lines and picks a reading", async () => {
    const f = fixture({ current: { lyrics: { plainLyrics: "こんにちは世界\n\n夜の歌" } },
      reply: JSON.stringify({ lines: [{ i: 0, t: "Hello world", r: "こんにちはせかい" }, { i: 1, t: "Song of night", r: "よるのうた" }] }) });
    const state = await confirmed(f);
    expect(state.confirm).toMatchObject({ lines: 2, reading: "hiragana" });
    expect(await f.manager.handle(startRequest(state))).toMatchObject({ count: 3,
      lines: [{ t: "Hello world", r: "こんにちはせかい" }, {}, { t: "Song of night", r: "よるのうた" }] });
  });

  it("refuses when the destination, AI settings or lyrics changed after the review", async () => {
    const f = fixture();
    const state = await confirmed(f);
    const changed = "aiSongsTheEndpointChangedDuringConfirmationPleaseTryAgain";
    await expect(f.manager.handle({ ...startRequest(state), consentTarget: "dummy-other" })).rejects.toMatchObject({ code: changed });
    await expect(f.manager.handle({ ...startRequest(state), aiRevision: "dummy-revision" })).rejects.toMatchObject({ code: changed });
    f.state.current = { ...f.state.current, lyrics: { syncedLyrics: "[00:01]Dummy other" } };
    await expect(f.manager.handle(startRequest(state))).rejects.toMatchObject({ code: "errLyricsTranslationLyricsChanged" });
    await expect(f.manager.handle({ ...startRequest(state), requestId: "../bad" })).rejects.toMatchObject({ code: "errLyricsTranslationInvalidRequest" });
    expect(f.requestAi).not.toHaveBeenCalled();
  });

  it("runs one request at a time and cancels when the page port drops", async () => {
    let signal: AbortSignal | undefined;
    const f = fixture({ requestAi: (_messages, _parse, value) => { signal = value; return new Promise(() => {}); } });
    const state = await confirmed(f);
    const listeners: (() => void)[] = [];
    const port = { name: "lyrics-translation:dummy-request-1", disconnect: vi.fn(), onDisconnect: { addListener: (listener: () => void) => listeners.push(listener) } };
    expect(f.manager.watchPort(port as unknown as chrome.runtime.Port)).toBe(true);
    const running = f.manager.handle(startRequest(state));
    await vi.waitFor(() => expect(signal).toBeDefined());
    await expect(f.manager.handle(startRequest(state, "dummy-request-2"))).rejects.toMatchObject({ code: "errLyricsTranslationBusy" });
    listeners.forEach(listener => listener());
    await expect(running).rejects.toMatchObject({ code: "errLyricsTranslationCanceled" });
    expect(signal!.aborted).toBe(true);
    expect(f.manager.isActive()).toBe(false);
    expect(Object.keys(f.stored)).toEqual([]);
    expect(f.manager.watchPort({ name: "text-playlist:dummy" } as unknown as chrome.runtime.Port)).toBe(false);
  });

  it("times out and does not cache failures", async () => {
    const slow = fixture({ requestAi: () => new Promise(() => {}), timeoutMs: 20 });
    await expect(slow.manager.handle(startRequest(await confirmed(slow)))).rejects.toMatchObject({ code: "errLyricsTranslationTimedOut" });
    const failure = Object.assign(new Error("errLyricsTranslationResponseInvalid"), { code: "errLyricsTranslationResponseInvalid" });
    const failing = fixture({ requestAi: async () => { throw failure; } });
    const state = await confirmed(failing);
    await expect(failing.manager.handle(startRequest(state))).rejects.toBe(failure);
    expect(failing.stored).toEqual({});
    expect(await failing.manager.handle({ target: "background", type: "lyrics-translation-state" })).toHaveProperty("confirm");
  });

  it("does not return a result once the track changed", async () => {
    const f = fixture({ requestAi: async (_messages, parse) => {
      f.state.playing = "yt:dummyVid002";
      return parse(JSON.stringify({ lines: [{ i: 0, t: "最初" }] }))!;
    } });
    await expect(f.manager.handle(startRequest(await confirmed(f)))).rejects.toMatchObject({ code: "errLyricsTranslationLyricsChanged" });
    f.state.playing = track.id;
    f.state.current = { ...f.state.current, track: { ...track, id: "yt:dummyVid002" } };
    expect(await f.manager.handle({ target: "background", type: "lyrics-translation-state" })).toEqual(unavailable);
  });

  it("discards the reply and caches nothing when the switch is turned off during the send", async () => {
    const f = fixture({ requestAi: async (_messages, parse) => {
      f.data.settings = { ...f.data.settings, lyricsTranslationEnabled: false };
      return parse(JSON.stringify({ lines: [{ i: 0, t: "最初" }] }))!;
    } });
    await expect(f.manager.handle(startRequest(await confirmed(f)))).rejects.toMatchObject({ code: "errLyricsTranslationUnavailable" });
    expect(f.stored).toEqual({});
    const withdrawn = fixture({ requestAi: async (_messages, parse) => {
      delete withdrawn.data.aiConsent;
      return parse(JSON.stringify({ lines: [{ i: 0, t: "最初" }] }))!;
    } });
    await expect(withdrawn.manager.handle(startRequest(await confirmed(withdrawn)))).rejects.toMatchObject({ code: "errLyricsTranslationUnavailable" });
    expect(withdrawn.stored).toEqual({});
  });

  it("stops a running request on demand", async () => {
    let signal: AbortSignal | undefined;
    const f = fixture({ requestAi: (_messages, _parse, value) => { signal = value; return new Promise(() => {}); } });
    const running = f.manager.handle(startRequest(await confirmed(f)));
    await vi.waitFor(() => expect(signal).toBeDefined());
    f.manager.stop();
    await expect(running).rejects.toMatchObject({ code: "errLyricsTranslationCanceled" });
    expect(signal!.aborted).toBe(true);
    expect(f.stored).toEqual({});
  });

  it("drops a pending result when the cache is cleared", async () => {
    const f = fixture();
    const state = await confirmed(f);
    await f.cache.put(state.key, [{ i: 0, t: "最初" }]);
    await f.cache.clear();
    expect(f.stored).toEqual({});
    expect(await f.manager.handle({ target: "background", type: "lyrics-translation-state" })).toHaveProperty("confirm");
  });
});

describe("AI queue lyrics requests", () => {
  it("sends to the lyrics task destination and reports its own errors", async () => {
    const f = fixture();
    const save = vi.fn(async (patch: Partial<LocalData>) => { Object.assign(f.data, patch); });
    const queue = createAiQueue({ run: async task => task(), getData: () => f.data, getGeneration: () => 0, save,
      metadataAllowed: () => true, findCurrent: () => undefined, apply: vi.fn(), getMetadataDeps: vi.fn() });
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ choices: [{ message: { content: "not lyrics" } }] }));
    vi.stubGlobal("fetch", fetchImpl);
    vi.stubGlobal("chrome", { permissions: { contains: vi.fn().mockResolvedValue(true) }, runtime: { sendMessage: vi.fn() },
      storage: { local: { get: vi.fn(async () => ({})) } } });
    const confirm = { consentTarget: f.target, aiRevision: f.data.settings.ai.updatedAt };
    await expect(queue.requestLyrics([{ role: "user", content: "dummy" }], () => undefined, new AbortController().signal, confirm))
      .rejects.toMatchObject({ code: "errLyricsTranslationResponseInvalid" });
    expect(fetchImpl).toHaveBeenCalledOnce();
    delete f.data.aiConsent;
    await expect(queue.requestLyrics([{ role: "user", content: "dummy" }], () => undefined, new AbortController().signal, confirm))
      .rejects.toMatchObject({ code: "errLyricsTranslationConsentRequired" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
