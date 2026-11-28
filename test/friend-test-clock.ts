const realSetTimeout = globalThis.setTimeout;

/** Wait for WebCrypto and queued protocol work without advancing the network clock. */
export async function waitFor(assertion: () => void): Promise<void> {
  const deadline = performance.now() + 10_000;
  for (;;) {
    try { assertion(); return; }
    catch (error) {
      if (performance.now() >= deadline) throw error;
      await new Promise<void>(resolve => realSetTimeout(resolve, 1));
    }
  }
}
