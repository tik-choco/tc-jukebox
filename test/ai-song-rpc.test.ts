import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OaiMediaProgress } from "@tik-choco/mistai";
import { aiTarget } from "../src/shared/ai-consent";
import { CONSENT_VERSION } from "../src/shared/consent";
import { migrateAiSettings, resolveAiTarget } from "../src/shared/ai-config";
import { createAiSongRpc } from "../src/offscreen/ai-song-rpc";
import { MistlOriginNotAllowedError } from "../src/shared/ai-errors";

const mocks = vi.hoisted(() => ({
  createComposer: vi.fn(), start: vi.fn(), cancel: vi.fn(), dispose: vi.fn(), listModelEntries: vi.fn(),
  context: vi.fn(), store: vi.fn(), send: vi.fn(),
}));
vi.mock("../src/offscreen/ai-composition", () => ({ createAiComposition: mocks.createComposer }));
vi.mock("../src/offscreen/ai-song-context", () => ({ readAiSongAiContext: mocks.context }));
vi.mock("../src/offscreen/ai-song-store", () => ({ storeAiSong: mocks.store }));

function fixture() {
  const ai = migrateAiSettings({ mode: "room", roomId: "private-room", model: "music-model" });
  const consentTarget = aiTarget(resolveAiTarget({ ai })!);
  const context = { settings: { ai }, consent: { version: CONSENT_VERSION, decidedAt: 1, global: "off", autoImport: false, allSites: false },
    aiConsent: { at: 1, target: consentTarget } };
  mocks.context.mockResolvedValue(context);
  return { rpc: createAiSongRpc(() => true, async () => {}), context,
    request: { target: "offscreen", type: "ai-song-compose", requestId: "request-1", model: "music-model", prompt: "private-prompt", consentTarget } as const };
}

beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset());
  mocks.createComposer.mockReturnValue(mocks);
  mocks.send.mockResolvedValue(undefined);
  vi.stubGlobal("chrome", { runtime: { sendMessage: mocks.send } });
});
afterEach(() => vi.unstubAllGlobals());

it("relays progress without job or status values and stores the received audio", async () => {
  const { rpc, request } = fixture();
  const audio = { bytes: new TextEncoder().encode("ID3dummy"), mime: "audio/mpeg" };
  mocks.start.mockImplementation(async (_model, _prompt, _signal, onProgress) => {
    onProgress({ stage: "downloading", progress: 0.5, bytesReceived: 8,
      job: { roomId: "private-room", providerId: "private-provider", family: "music", id: "private-job" }, status: { private: "secret" } });
    return audio;
  });
  mocks.store.mockResolvedValue({ id: "saved-song" });
  expect(await rpc.handle(request)).toEqual({ ok: true, song: { id: "saved-song" } });
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith({ target: "dashboard", type: "ai-song-progress", requestId: "request-1",
    progress: { stage: "downloading", progress: 0.5, bytesReceived: 8 } });
  expect(mocks.store).toHaveBeenCalledWith(audio.bytes, { title: "無題の AI 曲", prompt: request.prompt, model: request.model }, expect.any(Function));
});

it("aborts the composer and discards late progress and audio after cancellation", async () => {
  const { rpc, request } = fixture();
  let finish!: (value: unknown) => void;
  let onProgress!: (progress: OaiMediaProgress) => void;
  let signal!: AbortSignal;
  mocks.start.mockImplementation((_model, _prompt, currentSignal, currentProgress) => {
    signal = currentSignal; onProgress = currentProgress;
    return new Promise(resolve => { finish = resolve; });
  });
  const pending = rpc.handle(request);
  await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledOnce());
  expect(await rpc.handle({ target: "offscreen", type: "ai-song-cancel", requestId: request.requestId })).toEqual({ ok: true });
  expect(signal.aborted).toBe(true);
  expect(mocks.cancel).toHaveBeenCalledOnce();
  onProgress({ stage: "completed", bytesReceived: 8 } as OaiMediaProgress);
  finish({ bytes: new Uint8Array(8), mime: "audio/mpeg" });
  expect(await pending).toMatchObject({ ok: false, error: expect.stringContaining("キャンセル") });
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.store).not.toHaveBeenCalled();
});

it("returns music model metadata for the metered picker", async () => {
  const { rpc } = fixture();
  const modelEntries = [{ id: "music-model", kind: "music", metered: true }];
  mocks.listModelEntries.mockResolvedValue(modelEntries);
  expect(await rpc.handle({ target: "offscreen", type: "ai-song-models" })).toEqual({ ok: true, models: ["music-model"], modelEntries });
});

it.each(["ai-song-compose", "ai-song-models"] as const)("passes safe origin permission guidance through the %s RPC", async type => {
  const extensionId = "cchepdchomekhaciimneaklbbkkjcghi";
  vi.stubGlobal("chrome", { runtime: { id: extensionId, sendMessage: mocks.send } });
  const { rpc, request } = fixture();
  const error = new MistlOriginNotAllowedError();
  mocks.start.mockRejectedValue(error);
  mocks.listModelEntries.mockRejectedValue(error);
  const response = await rpc.handle(type === "ai-song-compose" ? request : { target: "offscreen", type });
  expect(response).toEqual({ ok: false, code: "MISTL_ORIGIN_NOT_ALLOWED",
    error: `mistl がこの拡張機能からの接続を許可していません。mistl の ai.api_allowed_origins に chrome-extension://${extensionId} を追加してください` });
  expect(mocks.store).not.toHaveBeenCalled();
  expect(JSON.stringify(response)).not.toContain(request.prompt);
});

it("revalidates active approval on local settings or consent changes", () => {
  type StorageListener = Parameters<typeof chrome.storage.onChanged.addListener>[0];
  const addListener = vi.fn<(listener: StorageListener) => void>();
  const removeListener = vi.fn<(listener: StorageListener) => void>();
  vi.stubGlobal("chrome", { storage: { onChanged: { addListener, removeListener } } });
  fixture();
  const approvalChanged = vi.fn();
  const unsubscribe = mocks.createComposer.mock.calls[0][0].subscribeApprovalChanges(approvalChanged);
  const listener = addListener.mock.calls[0][0];
  listener({ aiConsent: {} }, "sync");
  listener({ library: {} }, "local");
  expect(approvalChanged).not.toHaveBeenCalled();
  listener({ aiConsent: {} }, "local");
  listener({ consent: {} }, "local");
  listener({ settings: {} }, "local");
  expect(approvalChanged).toHaveBeenCalledTimes(3);
  unsubscribe();
  expect(removeListener).toHaveBeenCalledExactlyOnceWith(listener);
});
