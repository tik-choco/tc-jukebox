// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { PeerVersionCounts } from "../src/dashboard/peer-versions";

afterEach(() => { render(null, document.body); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("renders only aggregate version counts and refreshes expired peers", async () => {
  vi.useFakeTimers();
  const sendMessage = vi.fn().mockResolvedValue([{ version: 3, count: 2 }, { version: 4, count: 1 }]);
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  await act(async () => render(createElement(PeerVersionCounts, {}), document.body));
  await act(async () => { await Promise.resolve(); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "peer-version-counts" });
  expect(document.body.textContent).toBe("版の違うピア 3 人 (v3: 2 人、v4: 1 人)");
  sendMessage.mockResolvedValue([]);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(document.body.textContent).toBe("版の違うピア 0 人");
  await act(async () => render(null, document.body));
  expect(vi.getTimerCount()).toBe(0);
});
