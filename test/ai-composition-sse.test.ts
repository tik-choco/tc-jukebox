import { afterEach, describe, expect, it, vi } from "vitest";
import { readCompositionSse } from "../src/offscreen/ai-composition-sse";
import { compositionBody, createAiComposition } from "../src/offscreen/ai-composition";
import { compositionRoomTransport } from "../src/offscreen/ai-composition-transport";
import { AiSongResponseError, MAX_AI_AUDIO_BYTES, parseAiSongResponse } from "../src/shared/ai-song-response";
import { aiTarget } from "../src/shared/ai-consent";
import { defaultAiSettings } from "../src/shared/ai-config";
import { CONSENT_VERSION } from "../src/shared/consent";

const signal = () => new AbortController().signal;
const event = (data: string) => `data: ${JSON.stringify({ choices: [{ delta: { audio: { data } } }] })}\r\n\r\n`;
const response = (data: string) => new Response(data, { headers: { "content-type": "text/event-stream" } });
const settings = { ...defaultAiSettings, mode: "http" as const, baseUrl: "https://openrouter.ai/api/v1", model: "dummy-lyria" };

afterEach(() => vi.unstubAllGlobals());

describe("OpenRouter composition stream", () => {
  it("joins partial base64 quartets across SSE and UTF-8 transport boundaries", async () => {
    const encoded = btoa("ID3dummy");
    const wire = `: keepalive\n\n${event(encoded.slice(0, 3))}${event(encoded.slice(3, 7))}${event(encoded.slice(7))}data: [DONE]\r\n\r\n`;
    const chunks = new TextEncoder().encode(wire);
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      for (let index = 0; index < chunks.length; index += 7) controller.enqueue(chunks.slice(index, index + 7));
      controller.close();
    } });
    const parsed = parseAiSongResponse(await readCompositionSse(new Response(stream), signal()));
    expect(parsed.mime).toBe("audio/mpeg");
    expect(new TextDecoder().decode(parsed.bytes)).toBe("ID3dummy");
  });

  it("refuses truncated streams, malformed fragments and disallowed audio", async () => {
    await expect(readCompositionSse(response(event(btoa("ID3dummy"))), signal())).rejects.toThrow("途中");
    await expect(readCompositionSse(response(event("!malformed!") + "data: [DONE]\n"), signal())).rejects.toThrow();
    const unsupported = await readCompositionSse(response(event(btoa("dummy")) + "data: [DONE]"), signal());
    expect(() => parseAiSongResponse(unsupported)).toThrow("対応していない音声形式");
  });

  it("bounds announced wire size before reading", async () => {
    const excessive = response("data: [DONE]\n");
    excessive.headers.set("content-length", String(Math.ceil(MAX_AI_AUDIO_BYTES / 3) * 4 + 4 * 1024 * 1024 + 1));
    await expect(readCompositionSse(excessive, signal())).rejects.toThrow();
  });

  it("retains only structure when a completed stream has no audio", async () => {
    const raw = { choices: [{ delta: { content: "private-dummy-content" } }] };
    const promise = readCompositionSse(response(`data: ${JSON.stringify(raw)}\n\ndata: [DONE]\n`), signal());
    await expect(promise).rejects.toBeInstanceOf(AiSongResponseError);
    await expect(promise).rejects.toMatchObject({ structure: '{"choices":[{"delta":{"content":"string"}}]}' });
  });

  it("redacts provider stream errors", async () => {
    await expect(readCompositionSse(response('data: {"error":{"message":"private-upstream-dummy"}}\n'), signal()))
      .rejects.not.toThrow("private-upstream-dummy");
  });

  it("cancels a pending reader", async () => {
    const cancelled = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel: cancelled });
    const controller = new AbortController();
    const pending = readCompositionSse(new Response(stream), controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("uses streaming only for explicit OpenRouter HTTP Lyria connections", () => {
    expect(compositionBody("dummy-lyria", "dummy", settings)).toMatchObject({ modalities: ["text", "audio"], stream: true, audio: { format: "mp3" } });
    expect(compositionBody("dummy-lyria", "dummy", { ...settings, baseUrl: "http://127.0.0.1:6478/v1" })).toEqual(compositionBody("dummy-lyria", "dummy"));
    expect(compositionBody("dummy-lyria", "dummy", { ...settings, mode: "room" })).not.toHaveProperty("stream");
    expect(compositionBody("dummy-music", "dummy", settings)).not.toHaveProperty("stream");
    expect(compositionBody("dummy-lyria", "dummy", { ...settings, baseUrl: "https://openrouter.ai.example.invalid/v1" })).not.toHaveProperty("stream");
  });

  it("runs HTTP SSE through normal composition validation without a retry", async () => {
    vi.stubGlobal("chrome", { permissions: { contains: vi.fn(async () => true) } });
    const data = { settings: { ai: settings }, aiConsent: { at: 1, target: aiTarget(settings) },
      consent: { version: CONSENT_VERSION, decidedAt: 1, global: "off", autoImport: false, allSites: false } };
    const fetchImpl = vi.fn(async () => response(event(btoa("ID3dummy")) + "data: [DONE]\n"));
    const composition = createAiComposition({ getData: () => data, fetchImpl });
    expect((await composition.start("dummy-lyria", "dummy")).mime).toBe("audio/mpeg");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("waits for node readiness and prevents tunnel creation after cancellation", async () => {
    let ready!: () => void;
    const wait = vi.fn(() => new Promise<void>(resolve => { ready = resolve; }));
    const transport = compositionRoomTransport(wait);
    const controller = new AbortController();
    const pending = transport.request("dummy-room", { path: "/models", method: "GET", contentType: "application/json" }, controller.signal);
    expect(wait).toHaveBeenCalledWith(controller.signal);
    controller.abort();
    ready();
    await expect(pending).rejects.toThrow();
    transport.disconnect();
  });

  it("rechecks room consent after waiting for node readiness", async () => {
    const roomSettings = { ...settings, mode: "room" as const, roomId: "dummy-room" };
    const data = { settings: { ai: roomSettings }, aiConsent: { at: 1, target: aiTarget(roomSettings) },
      consent: { version: CONSENT_VERSION, decidedAt: 1, global: "off", autoImport: false, allSites: false } };
    const roomRequest = vi.fn(async () => ({ status: 200, body: "{}" }));
    const ensureRoomNode = vi.fn(async () => { data.aiConsent.at = 0; });
    const composition = createAiComposition({ getData: () => data, roomRequest, ensureRoomNode });
    await expect(composition.start("dummy-lyria", "dummy")).rejects.toThrow("キャンセル");
    expect(ensureRoomNode).toHaveBeenCalledOnce();
    expect(roomRequest).not.toHaveBeenCalled();
  });
});
