import { afterEach, expect, it, vi } from "vitest";
import { createAiQueue } from "../src/background/ai-queue";
import { aiTarget } from "../src/shared/ai-consent";
import { aiCacheKey } from "../src/shared/ai-tagging";
import { migrateAiSettings } from "../src/shared/ai-config";
import type { AiEnrichment } from "../src/shared/ai-config";
import type { LibraryEntry } from "../src/core/types";
import { CONSENT_VERSION } from "../src/shared/consent";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";

afterEach(() => { vi.unstubAllGlobals(); });

function entry(id = "dummy-song"): LibraryEntry {
  return { track: { id, title: "Dummy title", artist: "Dummy artist", tags: [] },
    liked: false, disliked: false, shared: false, plays: 0, skips: 0, addedAt: 1, metaCheckedAt: 1 };
}

function fixture(library: LibraryEntry[] = []) {
  const ai = migrateAiSettings({ mode: "http", baseUrl: "http://127.0.0.1:6478/v1", model: "dummy-model" });
  const data = { library, settings: { ...defaultSettings, ai, aiTaggingEnabled: true },
    consent: { version: CONSENT_VERSION, decidedAt: 1, global: "off", autoImport: false, allSites: false },
    aiConsent: { at: 1, target: aiTarget(ai) } } as LocalData;
  const metadataAllowed = vi.fn((_entry: LibraryEntry) => true);
  const save = vi.fn(async (patch: Partial<LocalData>) => { Object.assign(data, patch); });
  const queue = createAiQueue({ getData: () => data, run: async task => task(), getGeneration: () => 0,
    save, metadataAllowed, findCurrent: source => data.library.find(item => item.track.id === source.track.id),
    apply: async (current: LibraryEntry, result: AiEnrichment) => {
      if ("checkedAt" in result) { current.aiCheckedAt = result.checkedAt; current.track.tags = result.tags; }
    }, getMetadataDeps: vi.fn() });
  const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ choices: [{ message: { content:
    JSON.stringify({ tracks: [{ i: 0, tags: ["rock"] }] }) } }] }));
  vi.stubGlobal("fetch", fetchImpl);
  vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn() }, permissions: { contains: vi.fn().mockResolvedValue(true) } });
  return { data, queue, fetchImpl, save, metadataAllowed };
}

it("reports zero eligible tagging tracks without sending an AI request", async () => {
  const unchecked = { ...entry("dummy-unchecked"), metaCheckedAt: undefined };
  const checked = { ...entry("dummy-checked"), aiCheckedAt: 1 };
  const { data, queue, fetchImpl, metadataAllowed } = fixture([unchecked, checked, entry("dummy-blocked")]);
  metadataAllowed.mockImplementation(source => source.track.id !== "dummy-blocked");
  queue.schedule(true);
  await vi.waitFor(() => expect(data.aiStatus?.tagging).toEqual({ state: "empty", total: 0, processed: 0 }));
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("reports running counts and completed counts for tagging", async () => {
  const { data, queue, fetchImpl } = fixture([entry()]);
  let finish!: (response: Response) => void;
  fetchImpl.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  queue.schedule();
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
  expect(data.aiStatus?.tagging).toEqual({ state: "running", total: 1, processed: 0 });
  finish(Response.json({ choices: [{ message: { content: '{"tracks":[{"i":0,"tags":["rock"]}]}' } }] }));
  await vi.waitFor(() => expect(data.aiStatus?.tagging).toEqual({ state: "completed", total: 1, processed: 1 }));
});

it("counts tagging cache hits as processed without an HTTP request", async () => {
  const { data, queue, fetchImpl } = fixture([entry()]);
  data.aiTagCache = { [aiCacheKey(data.library[0].track)!]: { checkedAt: 1, tags: ["rock"] } };
  queue.schedule();
  await vi.waitFor(() => expect(data.aiStatus?.tagging).toEqual({ state: "completed", total: 1, processed: 1 }));
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("preserves completed counts during a later automatic no-op schedule", async () => {
  const { data, queue } = fixture([entry()]);
  queue.schedule();
  await vi.waitFor(() => expect(data.aiStatus?.tagging?.state).toBe("completed"));
  queue.schedule();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(data.aiStatus?.tagging).toEqual({ state: "completed", total: 1, processed: 1 });
});

it("clears running tagging status when a request is cancelled", async () => {
  const { data, queue, fetchImpl } = fixture([entry()]);
  fetchImpl.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true });
  }));
  queue.schedule();
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
  queue.stopTagging();
  await vi.waitFor(() => expect(data.aiStatus?.tagging).toEqual({ state: "cancelled", total: 1, processed: 0 }));
  expect(data.aiStatus?.running).toBe(false);
});

it("reports safe tagging failures while preserving mistl origin guidance", async () => {
  const { data, queue, fetchImpl } = fixture([entry()]);
  fetchImpl.mockResolvedValue(Response.json({ error: { message: "origin not allowed" } }, { status: 403 }));
  queue.schedule();
  await vi.waitFor(() => expect(data.aiStatus?.tagging).toEqual({ state: "failed", total: 1, processed: 0 }));
  expect(data.aiStatus?.errorCode).toBe("MISTL_ORIGIN_NOT_ALLOWED");
  expect(data.aiStatus?.error).toContain("ai.api_allowed_origins");
  expect(JSON.stringify(data.aiStatus)).not.toContain("origin not allowed");
});

it("retains the processed count when a later tagging request fails", async () => {
  const cached = entry("dummy-cached");
  const uncached = entry("dummy-uncached");
  uncached.track.title = "Other dummy title";
  const { data, queue, fetchImpl } = fixture([cached, uncached]);
  data.aiTagCache = { [aiCacheKey(cached.track)!]: { checkedAt: 1, tags: ["rock"] } };
  fetchImpl.mockResolvedValue(new Response(null, { status: 503 }));
  queue.schedule();
  await vi.waitFor(() => expect(data.aiStatus?.tagging).toEqual({ state: "failed", total: 2, processed: 1 }));
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it("persists scheduling errors with safe failure status", async () => {
  const { data, queue, fetchImpl, metadataAllowed } = fixture([entry()]);
  metadataAllowed.mockImplementationOnce(() => { throw new Error("private dummy prompt and title"); });
  queue.schedule();
  await vi.waitFor(() => expect(data.aiStatus?.tagging?.state).toBe("failed"));
  expect(data.aiStatus?.lastFailureAt).toEqual(expect.any(Number));
  expect(data.aiStatus?.error).toBe("AI タグ付けを完了できませんでした。");
  expect(JSON.stringify(data.aiStatus)).not.toContain("private dummy");
  expect(fetchImpl).not.toHaveBeenCalled();
});
