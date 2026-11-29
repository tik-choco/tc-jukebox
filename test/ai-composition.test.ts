import { afterEach, describe, expect, it, vi } from "vitest";
import { createAiComposition, compositionBody } from "../src/offscreen/ai-composition";
import { COMPOSITION_TIMEOUT_MS, compositionRoomTransport } from "../src/offscreen/ai-composition-transport";
import { createRoomConsumers, MistaiError, resolveOaiEndpoint, routeOaiProviders } from "@tik-choco/mistai";
import type { JobHandle, OaiMediaRequestOptions, RoomConsumers } from "@tik-choco/mistai";
import { createSharedMistaiNode } from "@tik-choco/mistseed";
import { MAX_AI_AUDIO_BYTES } from "../src/shared/ai-song-response";
import { aiTarget } from "../src/shared/ai-consent";
import { defaultAiSettings } from "../src/shared/ai-config";
import { CONSENT_VERSION } from "../src/shared/consent";

vi.mock("@tik-choco/mistai", async original => ({ ...await original<typeof import("@tik-choco/mistai")>(), createRoomConsumers: vi.fn() }));
const job = { roomId: "dummy-room", providerId: "peer-original", family: "music" as const, id: "dummy-job" };
const bytes = new TextEncoder().encode("ID3dummy");
function fixture(mode: "room" | "http" = "room") {
  const settings = { ai: { ...defaultAiSettings, mode, roomId: "dummy-room", model: "dummy-music" } };
  const data = { settings, aiRevision: "revision-1", consent: { version: CONSENT_VERSION, decidedAt: 1, global: "off", autoImport: false, allSites: false },
    aiConsent: { at: 1, target: aiTarget(settings.ai) } };
  const requestMusic = vi.fn(async (_room: string, _body: Record<string, unknown>, options?: OaiMediaRequestOptions) => {
    options?.onProgress?.({ job, stage: "polling", status: { status: "queued" }, progress: 0, bytesReceived: 0 });
    options?.onProgress?.({ job, stage: "downloading", status: { status: "completed" }, progress: 1, bytesReceived: bytes.length });
    options?.onProgress?.({ job, stage: "completed", status: { status: "completed" }, progress: 1, bytesReceived: bytes.length });
    return { job, providerId: job.providerId, status: { status: "completed" }, body: bytes, contentType: "audio/mpeg" };
  });
  const deleteJob = vi.fn(async (_job: JobHandle, _options?: { signal?: AbortSignal }) => ({ status: 200, contentType: "application/json", body: new Uint8Array() }));
  const disconnectRoom = vi.fn();
  const client = { requestMusic, deleteJob, disconnectRoom, roomConsumer: vi.fn() };
  vi.mocked(createRoomConsumers).mockReturnValue(client as unknown as RoomConsumers);
  const audio = { choices: [{ message: { audio: { data: btoa("ID3dummy") } } }] };
  const fetchImpl: typeof fetch = vi.fn(async () => Response.json(audio));
  let approvalChanged = () => {};
  const unsubscribeApproval = vi.fn();
  const composition = createAiComposition({ getData: () => data, fetchImpl,
    subscribeApprovalChanges(listener) { approvalChanged = listener; return unsubscribeApproval; },
  });
  return { data, requestMusic, deleteJob, disconnectRoom, client, fetchImpl, composition,
    approvalChanged: () => approvalChanged(), unsubscribeApproval };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("AI composition public media API", () => {
  it("creates music, forwards progress and receives inspected audio on the shared mistseed node", async () => {
    const { composition, requestMusic, disconnectRoom } = fixture();
    const onProgress = vi.fn();
    expect(await composition.start("dummy-music", "ダミーの楽曲", undefined, onProgress)).toEqual({ bytes, mime: "audio/mpeg" });
    expect(createRoomConsumers).toHaveBeenCalledWith(createSharedMistaiNode, expect.objectContaining({ strictModel: true, retry: false, requestTimeoutMs: COMPOSITION_TIMEOUT_MS }));
    expect(requestMusic).toHaveBeenCalledWith("dummy-room", { model: "dummy-music", prompt: "ダミーの楽曲" }, expect.objectContaining({
      signal: expect.any(AbortSignal), strictModel: true, maxBytes: MAX_AI_AUDIO_BYTES, timeoutMs: COMPOSITION_TIMEOUT_MS,
    }));
    expect(onProgress.mock.calls.map(([progress]) => progress.stage)).toEqual(["polling", "downloading", "completed"]);
    expect(onProgress.mock.calls[1][0].bytesReceived).toBe(bytes.length);
    expect(disconnectRoom).toHaveBeenCalledWith("dummy-room");
  });

  it.each(["missing", "stale", "mismatch"])("blocks %s consent before creating a consumer", async kind => {
    const { composition, data, requestMusic } = fixture();
    if (kind === "missing") data.aiConsent.at = 0;
    if (kind === "stale") data.consent.version--;
    if (kind === "mismatch") data.aiConsent.target = "dummy-other";
    await expect(composition.start("dummy-music", "dummy")).rejects.toThrow("送信同意");
    expect(requestMusic).not.toHaveBeenCalled();
  });

  it("requires a prompt and model before any network operation", async () => {
    const { composition, requestMusic } = fixture();
    await expect(composition.start("", "dummy")).rejects.toThrow();
    await expect(composition.start("dummy", "")).rejects.toThrow();
    await expect(composition.start("dummy", "x".repeat(501))).rejects.toThrow();
    expect(requestMusic).not.toHaveBeenCalled();
    expect(compositionBody("dummy-lyria", "dummy")).toHaveProperty("audio", { format: "mp3" });
  });

  it("passes strictModel so empty, unknown and mismatched provider model lists never receive the request", async () => {
    const { composition, requestMusic } = fixture();
    const providers = [
      { nodeId: "empty", services: ["oai"], models: [] },
      { nodeId: "unknown", services: ["oai"] },
      { nodeId: "different", services: ["oai"], models: ["other"] },
    ];
    requestMusic.mockImplementation(async (_room, body, options) => {
      const policy = resolveOaiEndpoint("POST", "/music");
      if (!policy.allowed) throw new Error("unexpected endpoint rejection");
      expect(routeOaiProviders(providers, policy, { model: body.model as string, strictModel: options?.strictModel }))
        .toMatchObject({ ok: false, code: "MODEL_NOT_FOUND" });
      throw new MistaiError("PROVIDER_NOT_FOUND", "private-model");
    });
    await expect(composition.start("dummy-music", "dummy")).rejects.toThrow();
    expect(requestMusic).toHaveBeenCalledOnce();
  });

  it("cancels through AbortSignal and deletes the job on its original provider with a fresh signal", async () => {
    const { composition, requestMusic, deleteJob } = fixture();
    let passedSignal: AbortSignal | undefined;
    requestMusic.mockImplementationOnce(async (_room, _body, options) => {
      passedSignal = options?.signal;
      options?.onProgress?.({ job, stage: "polling", status: { status: "queued" }, bytesReceived: 0 });
      return new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
    });
    const pending = composition.start("dummy-music", "dummy");
    await vi.waitFor(() => expect(requestMusic).toHaveBeenCalledOnce());
    await expect(composition.start("dummy-music", "dummy")).rejects.toThrow("進行中");
    composition.cancel();
    await expect(pending).rejects.toThrow("キャンセル");
    expect(passedSignal?.aborted).toBe(true);
    await vi.waitFor(() => expect(deleteJob).toHaveBeenCalledWith(job, { signal: expect.any(AbortSignal) }));
    expect(vi.mocked(deleteJob).mock.calls[0][1]?.signal?.aborted).toBe(false);
    await expect(composition.start("dummy-music", "dummy")).resolves.toHaveProperty("mime", "audio/mpeg");
  });

  it("honors already-aborted callers and times out even when a mock ignores abort", async () => {
    vi.useFakeTimers();
    const { composition, requestMusic } = fixture();
    const caller = new AbortController(); caller.abort();
    await expect(composition.start("dummy", "dummy", caller.signal)).rejects.toThrow("キャンセル");
    expect(requestMusic).not.toHaveBeenCalled();
    requestMusic.mockImplementation(() => new Promise(() => {}));
    const pending = composition.start("dummy", "dummy");
    const rejected = expect(pending).rejects.toThrow("5 分");
    await vi.advanceTimersByTimeAsync(COMPOSITION_TIMEOUT_MS);
    await rejected;
  });

  it.each(["consent", "destination", "revision"])("aborts pending SDK work when %s changes", async change => {
    const { composition, requestMusic, deleteJob, data, approvalChanged, unsubscribeApproval } = fixture();
    let signal: AbortSignal | undefined;
    requestMusic.mockImplementation(async (_room, _body, options) => {
      signal = options?.signal;
      options?.onProgress?.({ job, stage: "polling", status: { status: "queued" }, bytesReceived: 0 });
      return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
    });
    const pending = composition.start("dummy", "dummy");
    const rejected = expect(pending).rejects.toThrow("キャンセル");
    await vi.waitFor(() => expect(requestMusic).toHaveBeenCalledOnce());
    if (change === "consent") data.aiConsent.at = 0;
    if (change === "destination") data.settings.ai.roomId = "another-room";
    if (change === "revision") data.aiRevision = "revision-2";
    approvalChanged();
    await rejected;
    expect(signal?.aborted).toBe(true);
    await vi.waitFor(() => expect(unsubscribeApproval).toHaveBeenCalledOnce());
    // Cancelling the job is a transmission too, so it must not reach a destination that is no longer approved.
    expect(deleteJob).not.toHaveBeenCalled();
  });

  it("rechecks destination after node preparation before calling requestMusic", async () => {
    const { data, client, requestMusic } = fixture();
    const composition = createAiComposition({ getData: () => data, roomClient: client, ensureRoomNode: async () => { data.settings.ai.roomId = "changed-room"; } });
    await expect(composition.start("dummy", "dummy")).rejects.toThrow("キャンセル");
    expect(requestMusic).not.toHaveBeenCalled();
  });

  it("enforces the 32 MiB limit and inspects the actual format after the SDK returns", async () => {
    const { composition, requestMusic } = fixture();
    requestMusic.mockResolvedValueOnce({ job, providerId: job.providerId, status: { status: "completed" }, contentType: "audio/mpeg", body: new Uint8Array(MAX_AI_AUDIO_BYTES + 1) });
    await expect(composition.start("dummy", "dummy")).rejects.toThrow("32 MiB");
    requestMusic.mockResolvedValueOnce({ job, providerId: job.providerId, status: { status: "completed" }, contentType: "audio/mpeg", body: new TextEncoder().encode("unrecognized") });
    await expect(composition.start("dummy", "dummy")).rejects.toThrow("対応していない音声形式");
    requestMusic.mockRejectedValueOnce(new MistaiError("REQUEST_TOO_LARGE", "secret-content"));
    await expect(composition.start("dummy", "dummy")).rejects.toThrow("32 MiB");
  });

  it("redacts SDK remote errors and never resubmits a music creation", async () => {
    const { composition, requestMusic } = fixture();
    requestMusic.mockRejectedValue(new MistaiError("UPSTREAM_REQUEST_FAILED", "private-upstream-dummy"));
    await expect(composition.start("dummy", "dummy")).rejects.not.toThrow("private-upstream-dummy");
    expect(requestMusic).toHaveBeenCalledOnce();
  });

  it("discovers music and metered metadata from the public provider table", async () => {
    const { client, composition } = fixture();
    const providers = [
      { id: "chat", services: ["chat"], models: ["music-chat"], modelInfo: { "music-chat": { kind: "music" } } },
      { id: "music", services: ["oai"], models: ["custom-synth", "plain-chat"], modelInfo: { "custom-synth": { kind: "music" }, "plain-chat": { kind: "chat" } } },
      { id: "empty", services: ["oai"], models: [] },
      { id: "metered", services: ["oai"], models: ["custom-synth"], modelInfo: { "custom-synth": { metered: true } } },
    ];
    client.roomConsumer.mockReturnValue({ connect: vi.fn(async () => {}), status: { phase: "connected", providerId: "music", providers }, onStatusChange: vi.fn(() => () => {}) });
    expect(await composition.listModelEntries()).toEqual([{ id: "custom-synth", kind: "music", metered: true }]);
  });

  it("prevents public consumer creation after an already-aborted discovery", async () => {
    fixture();
    const controller = new AbortController(); controller.abort();
    await expect(compositionRoomTransport().discover("dummy-room", controller.signal)).rejects.toThrow();
    expect(createRoomConsumers).not.toHaveBeenCalled();
  });
});

describe("HTTP composition compatibility", () => {
  it.each(["dummy-music", "ace-step"])("preserves the local mistl origin error for %s composition", async model => {
    const { data } = fixture("http");
    const fetchImpl = vi.fn(async () => Response.json({ error: { message: "origin not allowed" } }, { status: 403 }));
    const composition = createAiComposition({ getData: () => data, fetchImpl });
    await expect(composition.start(model, "private-prompt")).rejects.toMatchObject({ code: "MISTL_ORIGIN_NOT_ALLOWED" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("preserves the local mistl origin error when listing music models", async () => {
    const { data } = fixture("http");
    const fetchImpl = vi.fn(async () => Response.json({ error: { message: "origin not allowed" } }, { status: 403 }));
    const composition = createAiComposition({ getData: () => data, fetchImpl });
    await expect(composition.listModelEntries()).rejects.toMatchObject({ code: "MISTL_ORIGIN_NOT_ALLOWED" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("keeps a remote composition 403 generic and hides its response body", async () => {
    const { data } = fixture("http");
    data.settings.ai.baseUrl = "https://ai.example.invalid/v1";
    data.aiConsent.target = aiTarget(data.settings.ai);
    const composition = createAiComposition({ getData: () => data,
      fetchImpl: vi.fn(async () => Response.json({ error: { message: "origin not allowed", detail: "private-body" } }, { status: 403 })) });
    const error = await composition.start("dummy-music", "private-prompt").catch(error => error);
    expect(error).toBeInstanceOf(Error);
    expect(error.code).not.toBe("MISTL_ORIGIN_NOT_ALLOWED");
    expect(error.message).not.toContain("origin not allowed");
    expect(error.message).not.toContain("private-body");
  });

  it("posts to the selected HTTP base without putting keys in the body", async () => {
    const { composition, data, fetchImpl } = fixture("http");
    data.settings.ai.apiKey = "dummy-key";
    await composition.start("dummy-music", "dummy");
    expect(fetchImpl).toHaveBeenCalledWith("http://127.0.0.1:6478/v1/chat/completions", expect.objectContaining({
      method: "POST", redirect: "error", credentials: "omit", headers: expect.objectContaining({ Authorization: "Bearer dummy-key" }),
    }));
    expect(vi.mocked(fetchImpl).mock.calls[0][1]?.body).not.toContain("dummy-key");
    expect(createRoomConsumers).not.toHaveBeenCalled();
  });

  it("keeps HTTP media job creation, polling, content bounds and cancellation", async () => {
    const { data } = fixture("http");
    const calls: string[] = [];
    let polls = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      calls.push(String(init?.method) + " " + path);
      if (path === "/v1/music") return Response.json({ id: "http-job", status: "queued" }, { status: 202 });
      if (path === "/v1/music/http-job/content") return new Response(bytes);
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      polls++;
      return Response.json({ id: "http-job", status: polls === 1 ? "in_progress" : "completed" });
    });
    const composition = createAiComposition({ getData: () => data, fetchImpl, pollIntervalMs: 1 });
    expect((await composition.start("ace-step", "dummy")).mime).toBe("audio/mpeg");
    expect(calls).toEqual(["POST /v1/music", "GET /v1/music/http-job", "GET /v1/music/http-job", "GET /v1/music/http-job/content"]);
    const oversized = createAiComposition({ getData: () => data, fetchImpl: vi.fn(async input => String(input).endsWith("/music")
      ? Response.json({ id: "http-job", status: "completed" }, { status: 202 })
      : new Response(new Uint8Array(1), { headers: { "content-length": String(MAX_AI_AUDIO_BYTES + 1) } })) });
    await expect(oversized.start("ace-step", "dummy")).rejects.toThrow("32 MiB");
    calls.length = 0;
    const cancellable = createAiComposition({ getData: () => data, fetchImpl, pollIntervalMs: 1_000 });
    const pending = cancellable.start("ace-step", "dummy");
    await vi.waitFor(() => expect(calls).toContain("POST /v1/music"));
    cancellable.cancel();
    await expect(pending).rejects.toThrow("キャンセル");
    await vi.waitFor(() => expect(calls).toContain("DELETE /v1/music/http-job"));
  });

  it("caches HTTP music kind and metered metadata and preserves safe compatibility fallback", async () => {
    const { data } = fixture("http");
    const paths: string[] = [];
    const fetchImpl = vi.fn(async input => {
      const path = new URL(String(input)).pathname; paths.push(path);
      if (path === "/v1/models") return Response.json({ data: [{ id: "custom-synth", kind: "music", metered: true }, { id: "chat", kind: "chat" }] });
      if (path === "/v1/chat/completions") return Response.json({ error: { code: "unsupported_path" } }, { status: 404 });
      if (path === "/v1/music") return Response.json({ id: "http-job", status: "completed" }, { status: 202 });
      return new Response(bytes);
    });
    const composition = createAiComposition({ getData: () => data, fetchImpl });
    expect(await composition.listModelEntries()).toEqual([{ id: "custom-synth", kind: "music", metered: true }]);
    paths.length = 0;
    await composition.start("custom-synth", "dummy");
    expect(paths).toEqual(["/v1/music", "/v1/music/http-job/content"]);
    paths.length = 0;
    await composition.start("unknown-music", "dummy");
    expect(paths).toEqual(["/v1/chat/completions", "/v1/music", "/v1/music/http-job/content"]);
  });
});
