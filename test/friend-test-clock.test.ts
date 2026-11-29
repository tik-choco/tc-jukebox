import { afterEach, expect, it, vi } from "vitest";
import { waitFor } from "./friend-test-clock";

afterEach(() => vi.useRealTimers());

it("waits for WebCrypto without advancing friend retry timers or invitation time", async () => {
  vi.useFakeTimers();
  const now = Date.now();
  const retry = vi.fn();
  setTimeout(retry, 1);
  let digest: ArrayBuffer | undefined;
  const operation = crypto.subtle.digest("SHA-256", new Uint8Array([1, 2, 3]))
    .then(value => { digest = value; });

  await waitFor(() => expect(digest?.byteLength).toBe(32));
  await operation;

  expect(Date.now()).toBe(now);
  expect(retry).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(retry).toHaveBeenCalledOnce();
});
