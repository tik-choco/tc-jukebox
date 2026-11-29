import { afterEach, expect, it, vi } from "vitest";
import { MESSAGES_JA, MistaiError } from "@tik-choco/mistai";
import { createAiQueue } from "../src/background/ai-queue";
import { aiTarget, hasAiConsent } from "../src/shared/ai-consent";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";
import { CONSENT_VERSION } from "../src/shared/consent";
import { aiRpcFailure } from "../src/shared/ai-errors";

const consent = { version: CONSENT_VERSION, decidedAt: 1, global: "off" as const, autoImport: false, allSites: false };
const settings = { ...defaultSettings, ai: { ...defaultSettings.ai, mode: "http" as const,
  baseUrl: "https://ai.example.invalid/v1", model: "dummy-model" } };
const messages = [{ role: "user" as const, content: "Dummy music metadata" }];

function fixture(overrides: Partial<LocalData> = {}) {
  const data = { library: [], settings, consent, aiConsent: { at: 1, target: aiTarget(settings.ai) }, ...overrides } as LocalData;
  const save = vi.fn(async (patch: Partial<LocalData>) => { Object.assign(data, patch); });
  const queue = createAiQueue({ run: async task => task(), getData: () => data, save,
    getGeneration: () => 0, metadataAllowed: () => false,
    findCurrent: () => undefined, apply: vi.fn(), getMetadataDeps: vi.fn() });
  const fetchImpl = vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: "dummy-result" } }] }));
  const sendMessage = vi.fn();
  vi.stubGlobal("fetch", fetchImpl);
  vi.stubGlobal("chrome", { permissions: { contains: vi.fn().mockResolvedValue(true) }, runtime: { sendMessage } });
  return { data, queue, save, fetchImpl, sendMessage };
}

afterEach(() => { vi.unstubAllGlobals(); });

it.each([
  { consent: undefined },
  { consent: { ...consent, version: CONSENT_VERSION - 1 } },
  { aiConsent: undefined },
  { aiConsent: { at: 1, target: "dummy-other-target" } },
  { aiConsent: { at: NaN, target: aiTarget(settings.ai) } },
])("blocks AI scheduling and mix transmission without current matching consent %j", async overrides => {
  const { data, queue, fetchImpl, sendMessage, save } = fixture(overrides);
  expect(hasAiConsent(data)).toBe(false);
  queue.schedule();
  expect(await queue.requestMix(messages, content => content, () => true)).toBeUndefined();
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it("allows an explicitly approved HTTP target and includes its model", async () => {
  const { queue, fetchImpl } = fixture();
  expect(await queue.requestMix(messages, content => content, () => true)).toBe("dummy-result");
  expect(fetchImpl).toHaveBeenCalledWith("https://ai.example.invalid/v1/chat/completions", expect.objectContaining({
    body: expect.stringContaining('"model":"dummy-model"'),
  }));
});

it("rechecks consent after awaiting host permissions", async () => {
  const { data, queue, fetchImpl } = fixture();
  vi.mocked(chrome.permissions.contains).mockImplementation(async () => { data.aiConsent = undefined; return true; });
  expect(await queue.requestMix(messages, content => content, () => true)).toBeUndefined();
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("cancels active and queued mix requests when the connection changes or data is erased", async () => {
  const { data, queue, fetchImpl } = fixture();
  let finish!: (response: Response) => void;
  fetchImpl.mockImplementation(() => new Promise<Response>(resolve => { finish = resolve; }));
  const active = queue.requestMix(messages, content => content, () => true);
  const queued = queue.requestMix(messages, content => content, () => true);
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
  const signal = fetchImpl.mock.calls[0][1].signal as AbortSignal;
  data.aiConsent = undefined;
  queue.cancel();
  expect(signal.aborted).toBe(true);
  finish(Response.json({ choices: [{ message: { content: "dummy-result" } }] }));
  expect(await active).toBeUndefined();
  expect(await queued).toBeUndefined();
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it("cancels a room request without waiting for the provider and drops the queued request", async () => {
  const ai = { ...settings.ai, mode: "room" as const, roomId: "dummy-room" };
  const { queue, sendMessage } = fixture({
    settings: { ...settings, ai }, aiConsent: { at: 1, target: aiTarget(ai) }, nodeId: "dummy-node",
    aiStatus: { roomStatus: "online", providers: [{ peerId: "dummy-peer", models: [ai.model] }] },
  });
  let reply!: (value: unknown) => void;
  sendMessage.mockImplementation(message => message.type === "ai-request"
    ? new Promise(resolve => { reply = resolve; }) : Promise.resolve({ ok: true }));
  const active = queue.requestMix(messages, content => content, () => true);
  const queued = queue.requestMix(messages, content => content, () => true);
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  const requestId = sendMessage.mock.calls[0][0].requestId;
  queue.cancel();
  expect(await Promise.all([active, queued])).toEqual([undefined, undefined]);
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "offscreen", type: "ai-cancel", requestId });
  reply({ ok: true, content: "dummy-result" });
  expect(sendMessage).toHaveBeenCalledTimes(2);
});

it("stores the room error code and its Japanese translation while discarding provider text and details", async () => {
  const ai = { ...settings.ai, mode: "room" as const, roomId: "dummy-room" };
  const { data, queue, sendMessage } = fixture({
    settings: { ...settings, ai }, aiConsent: { at: 1, target: aiTarget(ai) }, nodeId: "dummy-node",
    aiStatus: { roomStatus: "online", providers: [{ peerId: "dummy-peer", models: [ai.model] }] },
  });
  const failure = aiRpcFailure(new MistaiError("REMOTE_ERROR", "private provider detail", { prompt: "private prompt" }), "");
  const serialized = JSON.parse(JSON.stringify(failure));
  expect(serialized).toEqual({ ok: false, code: "REMOTE_ERROR", error: MESSAGES_JA.errors.REMOTE_ERROR });
  sendMessage.mockResolvedValue({ ...serialized, error: "private provider detail" });
  expect(await queue.requestMix(messages, content => content, () => true)).toBeUndefined();
  expect(data.aiStatus?.error).toBe(MESSAGES_JA.errors.REMOTE_ERROR);
  expect(data.aiStatus?.errorCode).toBe("REMOTE_ERROR");
});

it("requires approval again when the URL, room, or model changes", () => {
  const { data } = fixture();
  expect(hasAiConsent(data)).toBe(true);
  for (const ai of [
    { ...settings.ai, baseUrl: "https://other.example.invalid/v1" },
    { ...settings.ai, model: "dummy-other" },
    { ...settings.ai, mode: "room" as const, roomId: "dummy-room" },
  ]) expect(hasAiConsent({ ...data, settings: { ...settings, ai } })).toBe(false);
});
