import { afterEach, describe, expect, it, vi } from "vitest";
import { createAiComposition, compositionBody } from "../src/offscreen/ai-composition";
import type { CompositionRoomRequest } from "../src/offscreen/ai-composition-transport";
import { COMPOSITION_TIMEOUT_MS } from "../src/offscreen/ai-composition-transport";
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
});
