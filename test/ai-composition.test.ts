import { afterEach, describe, expect, it, vi } from "vitest";
import { createAiComposition, compositionBody } from "../src/offscreen/ai-composition";
import type { CompositionRoomRequest } from "../src/offscreen/ai-composition-transport";
import { COMPOSITION_TIMEOUT_MS, MUSIC_CONTENT_WINDOW_BYTES } from "../src/offscreen/ai-composition-transport";
import { MistaiError } from "@tik-choco/mistai";
import { MAX_AI_AUDIO_BYTES } from "../src/shared/ai-song-response";
import { aiTarget } from "../src/shared/ai-consent";
import { defaultAiSettings } from "../src/shared/ai-config";
import { CONSENT_VERSION } from "../src/shared/consent";

function fixture(mode: "room" | "http" = "room") {
  const settings = { ai: { ...defaultAiSettings, mode, roomId: "dummy-room", model: "dummy-music" } };
  const data = { settings, consent: { version: CONSENT_VERSION, decidedAt: 1, global: "off", autoImport: false, allSites: false },
    aiConsent: { at: 1, target: aiTarget(settings.ai) } };
  const audio = { choices: [{ message: { audio: { data: btoa("ID3dummy") } } }] };
  const roomRequest: CompositionRoomRequest = vi.fn(async () => ({ status: 200, body: JSON.stringify(audio) }));
  const fetchImpl: typeof fetch = vi.fn(async () => Response.json(audio));
  const composition = createAiComposition({ getData: async () => data, roomRequest, fetchImpl });
  return { data, roomRequest, fetchImpl, composition };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("AI composition", () => {
  it("sends only the selected prompt/model/audio fields via the room tunnel", async () => {
    const { composition, roomRequest } = fixture();
    expect((await composition.start("dummy-music", "ダミーの楽曲")).mime).toBe("audio/mpeg");
    expect(roomRequest).toHaveBeenCalledWith("dummy-room", {
      path: "/chat/completions", method: "POST", contentType: "application/json",
      body: JSON.stringify({ model: "dummy-music", messages: [{ role: "user", content: "ダミーの楽曲" }], modalities: ["audio"] }),
    }, expect.any(AbortSignal));
    expect(compositionBody("dummy-lyria", "dummy")).toHaveProperty("audio", { format: "mp3" });
  });

  it("posts to the selected HTTP base without leaking keys into the body", async () => {
    const { composition, data, fetchImpl } = fixture("http");
    data.settings.ai.apiKey = "dummy-key";
    await composition.start("dummy-music", "dummy");
    expect(fetchImpl).toHaveBeenCalledWith("http://127.0.0.1:6478/v1/chat/completions", expect.objectContaining({
      method: "POST", redirect: "error", credentials: "omit", headers: expect.objectContaining({ Authorization: "Bearer dummy-key" }),
    }));
    expect(vi.mocked(fetchImpl).mock.calls[0][1]?.body).not.toContain("dummy-key");
  });

  it.each(["missing", "stale", "mismatch"])("blocks requests under %s consent", async kind => {
    const { composition, data, roomRequest } = fixture();
    if (kind === "missing") data.aiConsent.at = 0;
    if (kind === "stale") data.consent.version--;
    if (kind === "mismatch") data.aiConsent.target = "dummy-other";
    await expect(composition.start("dummy-music", "dummy")).rejects.toThrow("送信同意");
    expect(roomRequest).not.toHaveBeenCalled();
  });

  it("fetches and filters room model candidates", async () => {
    const { composition, roomRequest } = fixture();
    vi.mocked(roomRequest).mockResolvedValue({ status: 200, body: JSON.stringify({ data: [{ id: "dummy-chat" }, { id: "dummy-song" }] }) });
    expect(await composition.listModels()).toEqual(["dummy-song"]);
    expect(roomRequest).toHaveBeenCalledWith("dummy-room", expect.objectContaining({ path: "/models", method: "GET" }), expect.any(AbortSignal));
  });

  it("requires a prompt and model before any network operation", async () => {
    const { composition, roomRequest } = fixture();
    await expect(composition.start("", "dummy")).rejects.toThrow();
    await expect(composition.start("dummy", "")).rejects.toThrow();
    await expect(composition.start("dummy", "x".repeat(501))).rejects.toThrow();
    expect(roomRequest).not.toHaveBeenCalled();
  });

  it("limits concurrency, cancels immediately and allows a new request", async () => {
    const { composition, roomRequest } = fixture();
    vi.mocked(roomRequest).mockImplementationOnce(() => new Promise(() => {}));
    const pending = composition.start("dummy", "dummy");
    await vi.waitFor(() => expect(roomRequest).toHaveBeenCalledOnce());
    await expect(composition.start("dummy", "dummy")).rejects.toThrow("進行中");
    composition.cancel();
    await expect(pending).rejects.toThrow("キャンセル");
    expect(vi.mocked(roomRequest).mock.calls[0][2].aborted).toBe(true);
    await expect(composition.start("dummy", "dummy")).resolves.toHaveProperty("mime", "audio/mpeg");
  });

  it("times out after five minutes even when transport ignores abort", async () => {
    vi.useFakeTimers();
    const { composition, roomRequest } = fixture();
    vi.mocked(roomRequest).mockImplementation(() => new Promise(() => {}));
    const pending = composition.start("dummy", "dummy");
    const rejected = expect(pending).rejects.toThrow("5 分");
    await vi.advanceTimersByTimeAsync(COMPOSITION_TIMEOUT_MS);
    await rejected;
  });

  it("honors caller cancellation and discards a response after consent changes", async () => {
    const { composition, roomRequest, data } = fixture();
    const controller = new AbortController(); controller.abort();
    await expect(composition.start("dummy", "dummy", controller.signal)).rejects.toThrow("キャンセル");
    expect(roomRequest).not.toHaveBeenCalled();
    vi.mocked(roomRequest).mockImplementation(async () => {
      data.aiConsent.at = 0;
      return { status: 200, body: JSON.stringify({ choices: [{ message: { audio: { data: btoa("ID3dummy") } } }] }) };
    });
    await expect(composition.start("dummy", "dummy")).rejects.toThrow("キャンセル");
  });

  it("redacts upstream errors and retains safe unsupported response structures", async () => {
    const { composition, roomRequest } = fixture();
    vi.mocked(roomRequest).mockRejectedValueOnce(new Error("音声 private-upstream-dummy"));
    await expect(composition.start("dummy", "dummy")).rejects.not.toThrow("private-upstream-dummy");
    vi.mocked(roomRequest).mockResolvedValue({ status: 200, body: JSON.stringify({ private: "dummy-content" }) });
    await expect(composition.start("dummy", "dummy")).rejects.toMatchObject({ structure: '{"private":"string"}' });
  });

  it("composes via room /music lifecycle with polling, peer pinning, and multi-window binary download", async () => {
    const { data } = fixture("room");
    const firstWindow = new Uint8Array(MUSIC_CONTENT_WINDOW_BYTES);
    firstWindow.set([0x49, 0x44, 0x33]); // ID3 header
    const secondWindow = Uint8Array.from([0xaa, 0xbb, 0xcc]);
    let polls = 0;
    let window2Attempts = 0;
    const roomResolveProvider = vi.fn(async () => ({ providerId: "peer-music-1", modelInfo: { kind: "music" } }));
    const roomRequest: CompositionRoomRequest = vi.fn(async (_roomId, req) => {
      if (req.method === "POST" && req.path === "/music") {
        expect(req.providerId).toBe("peer-music-1");
        expect(JSON.parse(req.body!)).toEqual({ model: "ace-step-1.5-turbo", prompt: "夜明けのシンセ" });
        return { status: 202, body: JSON.stringify({ id: "music_1", status: "queued" }), providerId: "peer-music-1" };
      }
      if (req.method === "GET" && req.path === "/music/music_1") {
        expect(req.providerId).toBe("peer-music-1");
        polls++;
        return { status: 200, body: JSON.stringify({ id: "music_1", status: polls === 1 ? "in_progress" : "completed" }) };
      }
      if (req.method === "GET" && req.path === `/music/music_1/content?range=0-${MUSIC_CONTENT_WINDOW_BYTES - 1}`) {
        expect(req.providerId).toBe("peer-music-1");
        expect(req.responseType).toBe("bytes");
        return { status: 206, body: "", bytes: firstWindow };
      }
      if (req.method === "GET" && req.path === `/music/music_1/content?range=${MUSIC_CONTENT_WINDOW_BYTES}-${2 * MUSIC_CONTENT_WINDOW_BYTES - 1}`) {
        expect(req.providerId).toBe("peer-music-1");
        window2Attempts++;
        if (window2Attempts === 1) return { status: 502, body: "{}" }; // transient retry on window > 0
        return { status: 206, body: "", bytes: secondWindow };
      }
      throw new Error(`unexpected request: ${req.method} ${req.path}`);
    });
    const composition = createAiComposition({
      getData: async () => data,
      roomRequest,
      roomResolveProvider,
      pollIntervalMs: 1,
      windowRetryBaseMs: 1,
    });

    const audio = await composition.start("ace-step-1.5-turbo", "夜明けのシンセ");
    expect(audio.mime).toBe("audio/mpeg");
    expect(audio.bytes.byteLength).toBe(MUSIC_CONTENT_WINDOW_BYTES + 3);
    expect(audio.bytes.slice(0, 3)).toEqual(Uint8Array.from([0x49, 0x44, 0x33]));
    expect(audio.bytes.slice(MUSIC_CONTENT_WINDOW_BYTES)).toEqual(secondWindow);
    expect(polls).toBe(2);
    expect(window2Attempts).toBe(2);
  });

  it("handles immediate completion with 200 content and 416 end-of-stream cleanly", async () => {
    const { data } = fixture("room");
    const wav = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
    const roomRequest: CompositionRoomRequest = vi.fn(async (_roomId, req) => {
      if (req.method === "POST" && req.path === "/music") {
        return { status: 201, body: JSON.stringify({ id: "job-now", status: "completed" }) };
      }
      if (req.method === "GET" && req.path.startsWith("/music/job-now/content?range=0-")) {
        return { status: 200, body: "", bytes: wav };
      }
      throw new Error(`unexpected: ${req.method} ${req.path}`);
    });
    const composition = createAiComposition({ getData: async () => data, roomRequest, pollIntervalMs: 1 });
    const audio = await composition.start("heartmula-oss-3b", "アコースティック");
    expect(audio).toEqual({ bytes: wav, mime: "audio/wav" });

    // Also verify exact-window boundary terminated by 416.
    const exactWindow = new Uint8Array(MUSIC_CONTENT_WINDOW_BYTES);
    exactWindow.set([0x4f, 0x67, 0x67, 0x53]); // OggS
    const boundaryRequest: CompositionRoomRequest = vi.fn(async (_roomId, req) => {
      if (req.method === "POST" && req.path === "/music") {
        return { status: 202, body: JSON.stringify({ id: "job-416", status: "completed" }) };
      }
      if (req.path.startsWith("/music/job-416/content?range=0-")) {
        return { status: 206, body: "", bytes: exactWindow };
      }
      if (req.path.startsWith(`/music/job-416/content?range=${MUSIC_CONTENT_WINDOW_BYTES}-`)) {
        return { status: 416, body: "" };
      }
      throw new Error(`unexpected: ${req.method} ${req.path}`);
    });
    const comp2 = createAiComposition({ getData: async () => data, roomRequest: boundaryRequest, pollIntervalMs: 1 });
    const res2 = await comp2.start("ace-step-1.5-turbo", "境界");
    expect(res2.mime).toBe("audio/ogg");
    expect(res2.bytes.byteLength).toBe(MUSIC_CONTENT_WINDOW_BYTES);
  });

  it("redacts failed jobs, rejects invalid job ids, and cleans up on cancel or consent revocation", async () => {
    const { data } = fixture("room");
    const calls: string[] = [];
    let revokeConsent = false;
    const roomRequest: CompositionRoomRequest = vi.fn(async (_roomId, req) => {
      calls.push(`${req.method} ${req.path}`);
      if (req.method === "POST" && req.path === "/music") {
        return { status: 202, body: JSON.stringify({ id: "music_cancel_1", status: "queued" }), providerId: "peer-1" };
      }
      if (req.method === "GET" && req.path === "/music/music_cancel_1") {
        if (revokeConsent) data.aiConsent.at = 0;
        return { status: 200, body: JSON.stringify({ id: "music_cancel_1", status: "in_progress" }) };
      }
      if (req.method === "DELETE" && req.path === "/music/music_cancel_1") {
        expect(req.providerId).toBe("peer-1");
        return { status: 200, body: "{}" };
      }
      throw new Error(`unexpected: ${req.method} ${req.path}`);
    });
    const composition = createAiComposition({
      getData: async () => data,
      roomRequest,
      pollIntervalMs: 5,
    });

    // Cancel mid-poll triggers best-effort DELETE.
    const pending = composition.start("ace-step-1.5-turbo", "cancel test");
    await vi.waitFor(() => expect(calls).toContain("POST /music"));
    composition.cancel();
    await expect(pending).rejects.toThrow("キャンセル");
    await vi.waitFor(() => expect(calls).toContain("DELETE /music/music_cancel_1"));

    // Mid-poll consent revocation triggers best-effort DELETE.
    calls.length = 0;
    revokeConsent = true;
    await expect(composition.start("ace-step-1.5-turbo", "revoke test")).rejects.toThrow("キャンセル");
    await vi.waitFor(() => expect(calls).toContain("DELETE /music/music_cancel_1"));
    data.aiConsent.at = 1;

    // Failed job redacts upstream details; invalid job id returns AiSongResponseError.
    const failRequest: CompositionRoomRequest = vi.fn(async (_roomId, req) => {
      if (req.method === "POST") return { status: 202, body: JSON.stringify({ id: "job_fail", status: "queued" }) };
      return { status: 200, body: JSON.stringify({ id: "job_fail", status: "failed", error: { message: "secret-upstream-detail" } }) };
    });
    const compFail = createAiComposition({ getData: async () => data, roomRequest: failRequest, pollIntervalMs: 1 });
    await expect(compFail.start("ace-step-1.5-turbo", "fail")).rejects.toSatisfy((error: Error) =>
      error.message.includes("失敗") && !error.message.includes("secret-upstream-detail"));

    const invalidIdRequest: CompositionRoomRequest = vi.fn(async () => ({
      status: 202, body: JSON.stringify({ id: "../evil", status: "queued", secret: "private" }),
    }));
    const compInvalid = createAiComposition({ getData: async () => data, roomRequest: invalidIdRequest, pollIntervalMs: 1 });
    await expect(compInvalid.start("ace-step-1.5-turbo", "bad id")).rejects.toMatchObject({
      structure: '{"id":"string","status":"string","secret":"string"}',
    });
  });

  it("falls back between /music and /chat/completions safely without crossing into OpenRouter or Lyria", async () => {
    const { data } = fixture("room");
    const audioPayload = { choices: [{ message: { audio: { data: btoa("ID3fallback") } } }] };
    const wav = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);

    // 1. ace-step-1.5-turbo tries /music first and falls back to /chat/completions on unsupported_path.
    const calls1: string[] = [];
    const req1: CompositionRoomRequest = vi.fn(async (_roomId, req) => {
      calls1.push(`${req.method} ${req.path}`);
      if (req.path === "/music") throw new MistaiError("REMOTE_ERROR", "", { code: "unsupported_path" });
      return { status: 200, body: JSON.stringify(audioPayload) };
    });
    const comp1 = createAiComposition({ getData: async () => data, roomRequest: req1, pollIntervalMs: 1 });
    expect((await comp1.start("ace-step-1.5-turbo", "fallback")).mime).toBe("audio/mpeg");
    expect(calls1).toEqual(["POST /music", "POST /chat/completions"]);

    // 2. Non-Lyria unknown model tries /chat/completions first and falls back to /music on 404.
    const calls2: string[] = [];
    const req2: CompositionRoomRequest = vi.fn(async (_roomId, req) => {
      calls2.push(`${req.method} ${req.path}`);
      if (req.path === "/chat/completions") return { status: 404, body: JSON.stringify({ error: { code: "unsupported_path" } }) };
      if (req.path === "/music") return { status: 202, body: JSON.stringify({ id: "job-fb", status: "completed" }) };
      return { status: 200, body: "", bytes: wav };
    });
    const comp2 = createAiComposition({ getData: async () => data, roomRequest: req2, pollIntervalMs: 1 });
    expect((await comp2.start("unknown-music-gen", "fallback")).mime).toBe("audio/wav");
    expect(calls2).toEqual(["POST /chat/completions", "POST /music", `GET /music/job-fb/content?range=0-${MUSIC_CONTENT_WINDOW_BYTES - 1}`]);

    // 3. Loopback HTTP 502 on /chat/completions falls back to HTTP /music; OpenRouter & Lyria do NOT fall back.
    const { data: httpData } = fixture("http");
    const httpCalls: string[] = [];
    const fetchMock: typeof fetch = vi.fn(async input => {
      const url = new URL(String(input));
      httpCalls.push(url.pathname);
      if (url.pathname === "/v1/chat/completions") return Response.json({ error: { message: "upstream backend error" } }, { status: 502 });
      if (url.pathname === "/v1/music") return Response.json({ id: "http-job", status: "completed" }, { status: 202 });
      if (url.pathname === "/v1/music/http-job/content") return new Response(wav, { status: 200, headers: { "content-type": "audio/wav" } });
      return new Response(null, { status: 404 });
    });
    const compHttp = createAiComposition({ getData: async () => httpData, fetchImpl: fetchMock, pollIntervalMs: 1 });
    expect((await compHttp.start("custom-music", "loopback")).mime).toBe("audio/wav");
    expect(httpCalls).toEqual(["/v1/chat/completions", "/v1/music", "/v1/music/http-job/content"]);

    httpCalls.length = 0;
    await expect(compHttp.start("google/lyria-3-pro", "lyria")).rejects.toThrow();
    expect(httpCalls).toEqual(["/v1/chat/completions"]);
  });

  it("discovers room models from provider_hello metadata and caches HTTP model kinds for routing", async () => {
    const { data } = fixture("room");
    const roomDiscover = vi.fn(async () => ({
      hasExplicitModels: true,
      models: ["ace-step-1.5-turbo", "heartmula-oss-3b", "llama-chat", "custom-synth-v2"],
      modelInfo: {
        "ace-step-1.5-turbo": { kind: "music" },
        "heartmula-oss-3b": { kind: "music", metered: true },
        "llama-chat": { kind: "chat" },
        "custom-synth-v2": { kind: "music" },
      },
    }));
    const roomComp = createAiComposition({ getData: async () => data, roomDiscover, roomRequest: vi.fn() });
    expect(await roomComp.listModels()).toEqual(["ace-step-1.5-turbo", "heartmula-oss-3b", "custom-synth-v2"]);

    // HTTP listModels caches kind="music" so an arbitrary name routes straight to /music without hitting /chat/completions.
    const { data: httpData } = fixture("http");
    const wav = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
    const httpPaths: string[] = [];
    const fetchMock: typeof fetch = vi.fn(async input => {
      const url = new URL(String(input));
      httpPaths.push(url.pathname);
      if (url.pathname === "/v1/models") {
        return Response.json({
          data: [
            { id: "custom-synth-v2", kind: "music" },
            { id: "lyria-chat", kind: "chat" },
            { id: "ace-step-1.5-turbo" },
          ],
        });
      }
      if (url.pathname === "/v1/music") return Response.json({ id: "http_job_2", status: "completed" }, { status: 202 });
      if (url.pathname === "/v1/music/http_job_2/content") {
        return new Response(wav, { status: 200, headers: { "content-type": "audio/wav" } });
      }
      return new Response(null, { status: 404 });
    });
    const httpComp = createAiComposition({ getData: async () => httpData, fetchImpl: fetchMock, pollIntervalMs: 1 });
    expect(await httpComp.listModels()).toEqual(["custom-synth-v2", "ace-step-1.5-turbo"]);
    httpPaths.length = 0;
    expect((await httpComp.start("custom-synth-v2", "cached kind")).mime).toBe("audio/wav");
    expect(httpPaths).toEqual(["/v1/music", "/v1/music/http_job_2/content"]);

    // Enforces 32 MiB binary HTTP download cap.
    const oversizedFetch: typeof fetch = vi.fn(async input => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/music") return Response.json({ id: "too_big", status: "completed" }, { status: 202 });
      return new Response(new Uint8Array(MAX_AI_AUDIO_BYTES + 1), {
        status: 200,
        headers: { "content-length": String(MAX_AI_AUDIO_BYTES + 1) },
      });
    });
    const compBig = createAiComposition({ getData: async () => httpData, fetchImpl: oversizedFetch, pollIntervalMs: 1 });
    await expect(compBig.start("ace-step-1.5-turbo", "too big")).rejects.toThrow("32 MiB");
  });
});
