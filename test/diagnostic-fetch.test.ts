import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const diagnostics = vi.hoisted(() => ({ enabled: false, generation: 0, record: vi.fn() }));
vi.mock("../src/shared/network-diagnostics", async importOriginal => ({
  ...await importOriginal<typeof import("../src/shared/network-diagnostics")>(), networkDiagnostics: diagnostics,
}));
import { diagnosticFetch } from "../src/shared/diagnostic-fetch";

function entries(): Record<string, unknown>[] {
  return diagnostics.record.mock.calls.map(call => (call[2] as () => Record<string, unknown>)());
}

describe("HTTP network diagnostics", () => {
  beforeEach(() => {
    diagnostics.enabled = false;
    diagnostics.generation = 0;
    diagnostics.record.mockReset();
  });
  afterEach(() => vi.restoreAllMocks());

  it("returns the original fetch promise without URL processing, timing or logging when disabled", async () => {
    const resource = { toString: () => { throw new Error("URL processing must stay lazy"); } } as unknown as RequestInfo;
    const now = vi.spyOn(performance, "now");
    const response = new Response("dummy");
    const promise = Promise.resolve(response);
    const fetchImpl = vi.fn(() => promise);
    expect(diagnosticFetch(resource, undefined, fetchImpl)).toBe(promise);
    expect(await promise).toBe(response);
    expect(now).not.toHaveBeenCalled();
    expect(diagnostics.record).not.toHaveBeenCalled();
  });

  it("records bounded URL categories, method, status and elapsed time without secrets", async () => {
    diagnostics.enabled = true;
    vi.spyOn(performance, "now").mockReturnValueOnce(100).mockReturnValue(123);
    const response = new Response("dummy body with title", { status: 503 });
    const fetchImpl = vi.fn(async () => response);
    expect(await diagnosticFetch("https://api.spotify.com/v1/me/top/tracks?token=dummy-token&title=Dummy+Song", {
      method: "get", headers: { Authorization: "Bearer dummy-secret" }, body: "dummy prompt",
    }, fetchImpl)).toBe(response);
    expect(entries()).toEqual([{
      event: "request", host: "api.spotify.com", path: "spotify-top-tracks", method: "GET",
      statusCode: 503, durationMs: 23, reason: "http-5xx",
    }]);
    expect(JSON.stringify(entries())).not.toMatch(/dummy|Bearer|token=|title=/);
    expect(response.bodyUsed).toBe(false);
  });

  it("hides private AI hosts, IP addresses, path secrets and query values", async () => {
    diagnostics.enabled = true;
    const fetchImpl = vi.fn(async () => new Response("dummy"));
    await diagnosticFetch("https://192.0.2.42/dummy-secret/chat/completions?key=dummy-key", { method: "POST" }, fetchImpl);
    await diagnosticFetch("https://dummy-private.invalid/did:dummy-key", undefined, fetchImpl);
    expect(entries().map(({ host, path }) => ({ host, path }))).toEqual([
      { host: "custom-endpoint", path: "ai-chat" }, { host: "custom-endpoint", path: "other" },
    ]);
  });

  it.each([
    [new DOMException("dummy secret", "TimeoutError"), "timeout"],
    [new DOMException("dummy secret", "AbortError"), "aborted"],
    [new TypeError("dummy secret"), "network-or-cors"],
    [new Error("dummy secret"), "network-error"],
  ])("categorizes rejected fetches while preserving the original error", async (error, reason) => {
    diagnostics.enabled = true;
    const fetchImpl = vi.fn(async () => { throw error; });
    await expect(diagnosticFetch("https://lrclib.net/api/get?track_name=dummy", undefined, fetchImpl)).rejects.toBe(error);
    expect(entries()[0]).toMatchObject({ host: "lrclib.net", path: "lyrics-get", reason });
    expect(JSON.stringify(entries())).not.toContain("dummy");
  });

  it("classifies timeout signal reasons and normal cancellation", async () => {
    diagnostics.enabled = true;
    for (const reason of [new DOMException("dummy", "TimeoutError"), new DOMException("dummy", "AbortError")]) {
      const controller = new AbortController();
      controller.abort(reason);
      const fetchImpl = vi.fn(async () => { throw new TypeError("dummy"); });
      await expect(diagnosticFetch("https://data.tik-choco.com/server/relays.json", { signal: controller.signal }, fetchImpl)).rejects.toThrow();
    }
    expect(entries().map(entry => entry.reason)).toEqual(["timeout", "aborted"]);
  });

  it("drops requests completed after disabling or clearing the log", async () => {
    diagnostics.enabled = true;
    let finish!: (response: Response) => void;
    const fetchImpl = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
    const request = diagnosticFetch("https://www.youtube.com/oembed?url=dummy", undefined, fetchImpl);
    diagnostics.generation += 1;
    finish(new Response("dummy"));
    await request;
    expect(diagnostics.record).not.toHaveBeenCalled();
    const second = diagnosticFetch("https://www.youtube.com/results?search_query=dummy", undefined, fetchImpl);
    diagnostics.enabled = false;
    finish(new Response("dummy"));
    await second;
    expect(diagnostics.record).not.toHaveBeenCalled();
  });
});
