// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createPreviewAudio } from "../src/offscreen/preview-audio";
import type { GlobalAiOffer, GlobalAiPreviewEvent, GlobalAiPreviewRequest } from "../src/shared/global-ai";

const offer: GlobalAiOffer = { peer: "test-peer", gid: `g:${"A".repeat(22)}`, title: "試聴曲", bytes: 3, mime: "audio/mpeg" };
const request: GlobalAiPreviewRequest = { target: "offscreen", type: "global-ai-audio", cmd: "load",
  token: "12345678-1234-1234-1234-123456789abc", peer: offer.peer, gid: offer.gid, volume: 50, muted: false };
const result = () => ({ offer, audio: new Blob([new Uint8Array([73, 68, 51])], { type: offer.mime }) });

function fixture() {
  const element = document.createElement("audio");
  const play = vi.spyOn(element, "play").mockResolvedValue();
  vi.spyOn(element, "pause").mockImplementation(() => {});
  vi.spyOn(element, "load").mockImplementation(() => {});
  const makeUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:global-preview-fixture");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const source = { preview: vi.fn(async () => result()), cancelPreview: vi.fn() };
  const notify = vi.fn<(event: GlobalAiPreviewEvent) => void>();
  const controller = createPreviewAudio(() => source, notify, () => element);
  return { element, play, makeUrl, revoke, source, notify, controller };
}

afterEach(() => vi.restoreAllMocks());

it("plays the verified preview Blob through local audio and releases its URL on completion", async () => {
  const { controller, source, element, play, makeUrl, revoke, notify } = fixture();
  const preview = result();
  source.preview.mockResolvedValueOnce(preview);
  await controller.command(request);
  expect(controller.media).toBe(element);
  expect(source.preview).toHaveBeenCalledExactlyOnceWith(offer.peer, offer.gid);
  expect(makeUrl).toHaveBeenCalledExactlyOnceWith(preview.audio);
  expect(element.volume).toBe(0.5);
  element.dispatchEvent(new Event("loadedmetadata"));
  expect(play).toHaveBeenCalledOnce();
  Object.defineProperty(element, "ended", { value: true });
  element.dispatchEvent(new Event("ended"));
  expect(controller.media).toBeUndefined();
  expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:global-preview-fixture");
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ token: request.token, event: "state", ended: true }));
  expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ token: request.token, event: "stopped" }));
});

it("cannot play rejected or superseded previews", async () => {
  const { controller, source, makeUrl, notify } = fixture();
  source.preview.mockRejectedValueOnce(new Error("invalid bytes"));
  await expect(controller.command(request)).rejects.toThrow();
  let resolve!: (preview: ReturnType<typeof result>) => void;
  source.preview.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const loading = controller.command(request);
  controller.reset();
  resolve(result());
  await expect(loading).rejects.toThrow();
  expect(makeUrl).not.toHaveBeenCalled();
  expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ token: request.token, event: "stopped" }));
});

it("keeps volume and mute changed during preview loading and applies fresh settings to the next preview", async () => {
  const { controller, source, element } = fixture();
  let resolve!: (preview: ReturnType<typeof result>) => void;
  source.preview.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const loading = controller.command(request);
  await controller.command({ ...request, cmd: "volume", value: 25 });
  await controller.command({ ...request, cmd: "mute", value: 1 });
  resolve(result());
  await loading;
  expect(element.volume).toBe(0.25);
  expect(element.muted).toBe(true);
  await controller.command({ ...request, token: "22345678-1234-1234-1234-123456789abc", volume: 25, muted: true });
  expect(element.volume).toBe(0.25);
  expect(element.muted).toBe(true);
  controller.reset();
});
