import { vi } from "vitest";

const { setImmediate } = await vi.importActual<{ setImmediate(): Promise<void> }>("node:timers/promises");
const realNow = performance.now.bind(performance);

/** Wait for WebCrypto and queued protocol work without advancing the network clock. */
export async function waitFor(assertion: () => void): Promise<void> {
  const deadline = realNow() + 10_000;
  for (;;) {
    try { assertion(); return; }
    catch (error) {
      if (realNow() >= deadline) throw error;
      // WebCrypto completes on the real event loop. Yield a turn without
      // advancing invitation expiry, retry timers, or the fake network clock.
      await setImmediate();
    }
  }
}
