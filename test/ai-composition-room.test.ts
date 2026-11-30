import { afterEach, expect, it, vi } from "vitest";
import { createRoomConsumers, MistaiError } from "@tik-choco/mistai";
import type { OaiMediaRequestOptions, RoomConsumers } from "@tik-choco/mistai";
import { createSharedMistaiNode } from "@tik-choco/mistseed";
import { createAiComposition } from "../src/offscreen/ai-composition";
import { HELLO_REPLY_INTERVAL_MS } from "../src/offscreen/ai-composition-transport";
import { defaultAiSettings } from "../src/shared/ai-config";
import { aiTarget } from "../src/shared/ai-consent";
import { CONSENT_VERSION } from "../src/shared/consent";

vi.mock("@tik-choco/mistai", async original => ({
  ...await original<typeof import("@tik-choco/mistai")>(), createRoomConsumers: vi.fn(),
}));

const room = "dummy-room";
const model = "dummy-synth";
const bytes = new TextEncoder().encode("ID3dummy");
const job = { roomId: room, providerId: "dummy-provider", family: "music" as const, id: "dummy-job" };

function fixture() {
  vi.useFakeTimers();
  const ai = { ...defaultAiSettings, mode: "room" as const, roomId: room };
  const data = { settings: { ai }, aiRevision: "dummy-revision",
    consent: { version: CONSENT_VERSION, decidedAt: 1, global: "off", autoImport: false, allSites: false },
    aiConsent: { at: 1, target: aiTarget(ai) } };
  const requestMusic = vi.fn(async (_room: string, _body: Record<string, unknown>, options?: OaiMediaRequestOptions) => {
    options?.onProgress?.({ job, stage: "polling", status: { status: "completed" }, bytesReceived: 0 });
    return { job, providerId: job.providerId, status: { status: "completed" }, body: bytes, contentType: "audio/mpeg" };
  });
  const disconnectRoom = vi.fn();
  const deleteJob = vi.fn();
  const connect = vi.fn(async () => {});
  const roomConsumer = vi.fn(() => ({ connect,
    status: { phase: "connected", providers: [
      { id: "dummy-provider", services: ["oai"], models: [model], modelInfo: { [model]: { kind: "music", metered: true } } },
    ] },
    onStatusChange: vi.fn(() => () => {}),
  }));
  vi.mocked(createRoomConsumers).mockReturnValue({ requestMusic, disconnectRoom, deleteJob, roomConsumer } as unknown as RoomConsumers);
  const composition = createAiComposition({ getData: () => data });
  return { composition, requestMusic, disconnectRoom, deleteJob, connect };
}

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it("shares the public consumer scope between discovery and successive compositions", async () => {
  const { composition, requestMusic, disconnectRoom, connect } = fixture();
  const discovered = composition.listModelEntries();
  await vi.advanceTimersByTimeAsync(500);
  await expect(discovered).resolves.toEqual([{ id: model, kind: "music", metered: true }]);
  await expect(composition.start(model, "dummy-prompt")).resolves.toEqual({ bytes, mime: "audio/mpeg" });
  await expect(composition.start(model, "dummy-prompt")).resolves.toEqual({ bytes, mime: "audio/mpeg" });
  expect(createRoomConsumers).toHaveBeenCalledExactlyOnceWith(createSharedMistaiNode,
    expect.objectContaining({ strictModel: true, retry: false }));
  expect(connect).toHaveBeenCalledExactlyOnceWith(room);
  expect(requestMusic).toHaveBeenCalledTimes(2);
  expect(disconnectRoom).not.toHaveBeenCalled();
  composition.dispose();
  expect(disconnectRoom).toHaveBeenCalledExactlyOnceWith(room);
});

it("retries PROVIDER_NOT_FOUND before onProgress once and succeeds after the remaining hello interval", async () => {
  const { composition, requestMusic, disconnectRoom, deleteJob } = fixture();
  requestMusic.mockImplementationOnce(() => new Promise((_, reject) => {
    setTimeout(() => reject(new MistaiError("PROVIDER_NOT_FOUND", "dummy-provider")), 2_000);
  }));
  const startedAt = Date.now();
  const pending = composition.start(model, "dummy-prompt");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(requestMusic).toHaveBeenCalledOnce();
  expect(disconnectRoom).toHaveBeenCalledExactlyOnceWith(room);
  await vi.advanceTimersByTimeAsync(HELLO_REPLY_INTERVAL_MS - 2_000 - 1);
  expect(requestMusic).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  await expect(pending).resolves.toEqual({ bytes, mime: "audio/mpeg" });
  expect(Date.now() - startedAt).toBe(HELLO_REPLY_INTERVAL_MS);
  expect(requestMusic).toHaveBeenCalledTimes(2);
  expect(disconnectRoom.mock.invocationCallOrder[0]).toBeLessThan(requestMusic.mock.invocationCallOrder[1]);
  expect(deleteJob).not.toHaveBeenCalled();
  composition.dispose();
  expect(disconnectRoom).toHaveBeenCalledTimes(2);
});

it("retries immediately when the last session hello interval has already elapsed", async () => {
  const { composition, requestMusic, disconnectRoom } = fixture();
  requestMusic.mockImplementationOnce(() => new Promise((_, reject) => {
    setTimeout(() => reject(new MistaiError("PROVIDER_NOT_FOUND", "dummy-provider")), HELLO_REPLY_INTERVAL_MS + 1_000);
  }));
  const pending = composition.start(model, "dummy-prompt");
  await vi.advanceTimersByTimeAsync(HELLO_REPLY_INTERVAL_MS + 1_000);
  await expect(pending).resolves.toEqual({ bytes, mime: "audio/mpeg" });
  expect(requestMusic).toHaveBeenCalledTimes(2);
  expect(disconnectRoom).toHaveBeenCalledExactlyOnceWith(room);
  composition.dispose();
});
