import { describe, expect, it } from "vitest";
import { isOverlayFrameSender, overlayFrameKey } from "../src/shared/overlay-frame";

const extensionId = "a".repeat(32);
const key = "example-playback";
const canonical = `chrome-extension://${extensionId}/embed-frame.html`;
const dynamic = "chrome-extension://example-dynamic-host/embed-frame.html";
const sender = { id: extensionId, tab: { id: 3 }, frameId: 2, url: `${canonical}#${key}` } as chrome.runtime.MessageSender;

describe("overlay extension frame identity", () => {
  function accepts(patch: Partial<chrome.runtime.MessageSender> = {}, url = dynamic) {
    return isOverlayFrameSender({ ...sender, ...patch }, key, 3, extensionId, url);
  }
  it("accepts the owned tab's exact canonical or current dynamic resource", () => {
    expect(accepts()).toBe(true);
    expect(accepts({ url: `${dynamic}#${key}` })).toBe(true);
  });
  it.each([
    { id: "b".repeat(32) }, { tab: { id: 4 } }, { frameId: 0 }, { frameId: -1 },
    { frameId: undefined }, { url: `https://example.org/embed-frame.html#${key}` },
    { url: `chrome-extension://${"b".repeat(32)}/embed-frame.html#${key}` },
    { url: `${canonical}?page=example#${key}` }, { url: `${canonical}#other-playback` },
    { url: canonical }, { url: `${canonical}/extra#${key}` },
    { url: `chrome-extension://${extensionId}/player.html#${key}` }, { url: "invalid" },
  ])("rejects a mismatched sender %j", patch => {
    expect(accepts(patch as Partial<chrome.runtime.MessageSender>)).toBe(false);
  });
  it("rejects malformed keys and hashes", () => {
    for (const hash of ["", "#", "#%", "#has%20space", "#../../page", `#${"x".repeat(129)}`]) {
      expect(overlayFrameKey(hash)).toBeUndefined();
    }
    expect(overlayFrameKey("#example-playback")).toBe(key);
    expect(isOverlayFrameSender(undefined, key, 3, extensionId, dynamic)).toBe(false);
    expect(isOverlayFrameSender(sender, "", 3, extensionId, dynamic)).toBe(false);
  });
});
