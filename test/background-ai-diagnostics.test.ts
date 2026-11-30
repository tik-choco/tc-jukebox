import { afterEach, expect, it, vi } from "vitest";
import { listAiModels, requestAiHttp } from "../src/shared/ai-http";
import { exportNetworkDiagnostics, networkDiagnostics } from "../src/shared/network-diagnostics";

afterEach(() => {
  networkDiagnostics.setEnabled(false);
  networkDiagnostics.clear();
});

it("records background AI model and task HTTP requests with safe categories through log export", async () => {
  networkDiagnostics.setSource("background");
  networkDiagnostics.setEnabled(true);
  const config = { baseUrl: "http://127.0.0.1:6478/v1", apiKey: "dummy-private-key", model: "dummy-private-model" };
  const fetchImpl = vi.fn<typeof fetch>(async resource => new Response(JSON.stringify(String(resource).endsWith("/models")
    ? { data: [{ id: config.model }] } : { choices: [{ message: { content: "dummy-private-response" } }] })));
  expect(await listAiModels(config, fetchImpl)).toEqual([config.model]);
  for (const task of ["tagging", "mix", "name"]) {
    expect(await requestAiHttp(config, [{ role: "user", content: `dummy-private-${task}-prompt-and-song-title` }], fetchImpl))
      .toBe("dummy-private-response");
  }
  const entries = networkDiagnostics.snapshot();
  expect(entries).toHaveLength(4);
  expect(entries.map(entry => [entry.source, entry.kind, entry.details.path, entry.details.method])).toEqual([
    ["background", "http", "ai-models", "GET"],
    ["background", "http", "ai-chat", "POST"],
    ["background", "http", "ai-chat", "POST"],
    ["background", "http", "ai-chat", "POST"],
  ]);
  for (const entry of entries) expect(entry.details).toMatchObject({ host: "local-endpoint", statusCode: 200,
    durationMs: expect.any(Number), reason: "ok" });
  const exported = exportNetworkDiagnostics(entries, { extensionVersion: "0.0.0", browser: "unknown", network: "offline" });
  expect(exported).not.toMatch(/dummy-private|127\.0\.0\.1|6478|Authorization|Bearer|messages/);
});

it("records local AI origin denials and failed background fetches without upstream text", async () => {
  networkDiagnostics.setSource("background");
  networkDiagnostics.setEnabled(true);
  const config = { baseUrl: "http://localhost:6478/v1", model: "dummy-private-model" };
  await expect(listAiModels(config, vi.fn(async () => new Response(JSON.stringify({ error: { message: "origin not allowed" } }), { status: 403 }))))
    .rejects.toMatchObject({ code: "MISTL_ORIGIN_NOT_ALLOWED" });
  await expect(requestAiHttp(config, [{ role: "user", content: "dummy-private-prompt" }], vi.fn(async () => {
    throw new TypeError("dummy-private-failure");
  }))).rejects.toMatchObject({ code: "UPSTREAM_REQUEST_FAILED" });
  expect(networkDiagnostics.snapshot().map(entry => entry.details.reason)).toEqual(["origin-not-allowed", "network-or-cors"]);
  expect(JSON.stringify(networkDiagnostics.snapshot())).not.toMatch(/dummy-private|origin not allowed|localhost|6478/);
});
