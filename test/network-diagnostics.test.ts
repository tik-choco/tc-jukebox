import { expect, it, vi } from "vitest";
import { PROTOCOL_VERSION } from "../src/core/constants";
import {
  createNetworkDiagnostics, diagnosticBrowserVersion, exportNetworkDiagnostics, NETWORK_DIAGNOSTICS_KEY,
  sanitizeDiagnosticHost, watchNetworkDiagnosticSettings,
} from "../src/shared/network-diagnostics";
import { VAULT_SETTING_FIELDS } from "../src/shared/vault-settings-fields";

it("skips the event factory, clock, and buffer while recording is disabled", () => {
  const clock = vi.fn(() => 100);
  const diagnostics = createNetworkDiagnostics(undefined, clock);
  const build = vi.fn(() => ({ event: "joined" }));
  diagnostics.record("p2p", "info", build);
  expect(build).not.toHaveBeenCalled();
  expect(clock).not.toHaveBeenCalled();
  expect(diagnostics.snapshot()).toEqual([]);
});

it("records enabled events and clears the buffer and pending generation on disable", () => {
  const diagnostics = createNetworkDiagnostics(undefined, () => 100);
  diagnostics.setSource("offscreen");
  diagnostics.setEnabled(true);
  diagnostics.record("p2p", "info", () => ({ event: "joined", room: "GLOBAL" }));
  expect(diagnostics.snapshot()).toEqual([{ time: 100, source: "offscreen", kind: "p2p", level: "info",
    details: { event: "joined", room: "GLOBAL" } }]);
  const generation = diagnostics.generation;
  diagnostics.setEnabled(false);
  expect(diagnostics.generation).toBeGreaterThan(generation);
  diagnostics.setEnabled(true);
  expect(diagnostics.snapshot()).toEqual([]);
});

it("evicts the oldest entries at the count and byte caps and drops an oversized entry", () => {
  const record = (diagnostics: ReturnType<typeof createNetworkDiagnostics>, count: number) => {
    diagnostics.record("p2p", "info", () => ({ event: "topology", count }));
  };
  const items = createNetworkDiagnostics({ entries: 2, bytes: 5_000, entryBytes: 2_000 }, () => 100);
  items.setEnabled(true);
  for (const count of [1, 2, 3, 4]) record(items, count);
  expect(items.snapshot().map(entry => entry.details.count)).toEqual([3, 4]);

  const oneEntrySize = new TextEncoder().encode(JSON.stringify(items.snapshot()[0])).byteLength;
  const bytes = createNetworkDiagnostics({ entries: 100, bytes: oneEntrySize, entryBytes: oneEntrySize }, () => 100);
  bytes.setEnabled(true);
  for (const count of [5, 6, 100]) record(bytes, count);
  expect(bytes.snapshot().map(entry => entry.details.count)).toEqual([6]);

  const perEntry = createNetworkDiagnostics({ entries: 100, bytes: 5_000, entryBytes: oneEntrySize - 1 }, () => 100);
  perEntry.setEnabled(true);
  record(perEntry, 7);
  expect(perEntry.snapshot()).toEqual([]);
});

it("keeps approved metadata and removes tokens, keys, track data, raw IDs, URLs and IPs", () => {
  const diagnostics = createNetworkDiagnostics(undefined, () => 100);
  diagnostics.setEnabled(true);
  const privateFields = {
    token: "dummy-spotify-token", apiKey: "dummy-api-key", Authorization: "Bearer dummy-auth",
    prompt: "Dummy Prompt", title: "Dummy Track", artist: "Dummy Artist", did: "did:key:dummy-key",
    privateKey: "dummy-secret-key", invite: "dummy-invite", roomId: "dummy-room", pairKey: "dummy-pair-key",
    peerId: "dummy-peer-id", query: "?token=dummy-query", ip: "192.0.2.5", candidate: "candidate:dummy 192.0.2.5",
  };
  const rawMessage = Object.values(privateFields).join(" ");
  diagnostics.record("wire", "warn", () => ({ ...privateFields, event: "rejected", reason: "format",
    room: "pair", direction: "in", candidateType: "relay", messageType: rawMessage,
    host: "192.0.2.5", path: `/track/${privateFields.query}`, error: new TypeError(rawMessage) }));
  diagnostics.record("p2p", "info", () => ({ event: "peer-connected", peerId: privateFields.peerId }));
  const [first, second] = diagnostics.snapshot();
  const dump = JSON.stringify([first, second]);
  for (const value of Object.values(privateFields)) expect(dump).not.toContain(value);
  expect(first.details).toEqual({ event: "rejected", reason: "format", room: "pair", direction: "in", candidateType: "relay",
    peer: expect.stringMatching(/^[a-f0-9]{8}$/), errorType: "TypeError", message: "接続の要求または応答を処理できませんでした。" });
  expect(first.details.peer).toBe(second.details.peer);
  expect(sanitizeDiagnosticHost(privateFields.ip)).toBe("custom-endpoint");
  expect(sanitizeDiagnosticHost("api.spotify.com")).toBe("api.spotify.com");
});

it("retains only approved values in AI diagnostic fields", () => {
  const diagnostics = createNetworkDiagnostics();
  diagnostics.setEnabled(true);
  diagnostics.record("wire", "warn", () => ({ room: "AI", direction: "in", messageType: "llm_error",
    event: "receive", code: "UNSUPPORTED_SERVICE", message: "private error text" }));
  diagnostics.record("wire", "warn", () => ({ room: "AI", direction: "in", messageType: "llm_error",
    event: "receive", code: "tools_unsupported" }));
  diagnostics.record("wire", "warn", () => ({ room: "AI", direction: "in", messageType: "lib-req",
    event: "rejected", code: "private_code" }));
  diagnostics.record("ai", "info", () => ({ event: "composition-progress", stage: "polling", progress: 0.25,
    bytes: 128, peerId: "private-provider-id", jobId: "private-job-id", model: "private-model", prompt: "private prompt" }));
  diagnostics.record("ai", "warn", () => ({ event: "composition-error", code: "private error text", statusCode: 500.5 }));
  expect(diagnostics.snapshot().map(entry => entry.details)).toEqual([
    { room: "AI", direction: "in", messageType: "llm_error", event: "receive", code: "UNSUPPORTED_SERVICE" },
    { room: "AI", direction: "in", messageType: "llm_error", event: "receive", code: "tools_unsupported" },
    { room: "AI", direction: "in", messageType: "unknown", event: "rejected" },
    { event: "composition-progress", stage: "polling", progress: 0.25, bytes: 128, peer: expect.stringMatching(/^[0-9a-f]{8}$/) },
    { event: "composition-error", code: "other", errorKind: "other" },
  ]);
});

it("retains only approved topology kinds and bounded numeric suppression counts", () => {
  const diagnostics = createNetworkDiagnostics();
  diagnostics.setEnabled(true);
  const record = (kind: unknown, suppressed: unknown) => diagnostics.record("p2p", "info", () => ({
    event: "topology", room: "AI", kind, suppressed, payload: "private-topology",
  }));
  for (const kind of ["overlay", "neighbors", "refresh", "position", "aoi-nodes"]) record(kind, 3);
  for (const count of [-1, Infinity, NaN, 0x100000000, "private-count"]) record("private-kind", count);
  expect(diagnostics.snapshot().map(entry => entry.details)).toEqual([
    ...["overlay", "neighbors", "refresh", "position", "aoi-nodes"].map(kind => ({ event: "topology", room: "AI", kind, suppressed: 3 })),
    ...Array.from({ length: 5 }, () => ({ event: "topology", room: "AI" })),
  ]);
  expect(JSON.stringify(diagnostics.snapshot())).not.toContain("private-");
});

it("replaces arbitrary AI type, code and error kind values and drops raw error details", () => {
  const diagnostics = createNetworkDiagnostics();
  diagnostics.setEnabled(true);
  diagnostics.record("wire", "warn", () => ({ room: "AI", direction: "in", event: "rejected", messageType: "private_type" }));
  diagnostics.record("wire", "warn", () => ({ room: "AI", direction: "in", event: "receive",
    messageType: "llm_error", code: "private_code" }));
  diagnostics.record("ai", "warn", () => ({
    event: "composition-error", code: "model_not_found", statusCode: 502, errorKind: "composition-request",
    errorType: "private_name", error: new TypeError("private_error"), message: "private_message",
    stack: "private_stack", body: "private_body",
  }));
  diagnostics.record("ai", "warn", () => ({ event: "composition-error", errorKind: "private_kind" }));
  const entries = diagnostics.snapshot();
  expect(entries.map(({ details }) => details)).toEqual([
    { room: "AI", direction: "in", event: "rejected", messageType: "unknown" },
    { room: "AI", direction: "in", event: "receive", messageType: "llm_error", code: "other" },
    { event: "composition-error", code: "model_not_found", statusCode: 502, errorKind: "composition-request" },
    { event: "composition-error", errorKind: "other" },
  ]);
  expect(JSON.stringify(entries)).not.toContain("private_");
});

it("requires device opt-in and developer mode, follows local changes, and excludes the opt-in from vault settings", async () => {
  type Listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
  let listener!: Listener;
  let finishRead!: (value: Record<string, unknown>) => void;
  const initialRead = new Promise<Record<string, unknown>>(resolve => { finishRead = resolve; });
  const storage = { local: { get: () => initialRead }, onChanged: { addListener: (fn: Listener) => { listener = fn; } } };
  const diagnostics = createNetworkDiagnostics();
  const settings = watchNetworkDiagnosticSettings(storage as unknown as typeof chrome.storage, diagnostics.setEnabled);
  listener({ settings: { newValue: { showDeveloperInfo: true } } }, "local");
  finishRead({ settings: { showDeveloperInfo: false } });
  await settings.ready;
  expect(diagnostics.enabled).toBe(false);
  listener({ [NETWORK_DIAGNOSTICS_KEY]: { newValue: true } }, "sync");
  expect(diagnostics.enabled).toBe(false);
  listener({ [NETWORK_DIAGNOSTICS_KEY]: { newValue: true } }, "local");
  expect(diagnostics.enabled).toBe(true);
  diagnostics.record("status", "info", () => ({ event: "state", status: "online" }));
  listener({ settings: { newValue: { showDeveloperInfo: false } } }, "local");
  expect(diagnostics.enabled).toBe(false);
  expect(diagnostics.snapshot()).toEqual([]);
  listener({ settings: { newValue: { showDeveloperInfo: true } } }, "local");
  expect(diagnostics.enabled).toBe(true);
  listener({ [NETWORK_DIAGNOSTICS_KEY]: { newValue: false } }, "local");
  expect(diagnostics.enabled).toBe(false);
  expect(VAULT_SETTING_FIELDS.map(({ key }) => key)).not.toContain(NETWORK_DIAGNOSTICS_KEY);
});

it("exports version, protocol, minimal browser version, network state, and entries as JSON", () => {
  const browser = diagnosticBrowserVersion({ userAgent: "Mozilla/5.0 (Dummy Platform) Chrome/132.0.0.0",
    userAgentData: { brands: [{ brand: "Chromium", version: "132" }, { brand: "Microsoft Edge", version: "132" }] } });
  expect(browser).toBe("Microsoft Edge/132");
  expect(diagnosticBrowserVersion({ userAgent: "Mozilla/5.0 (Dummy Platform) Chrome/132.0.0.0 Safari/537.36" }))
    .toBe("Chrome/132.0.0.0");
  const entries = [{ time: 1, source: "background", kind: "status", level: "error", details: { status: "error" } }] as const;
  const output = exportNetworkDiagnostics(entries, { extensionVersion: "0.1.0", browser, network: "error" });
  expect(output.split("\n").slice(1, 5)).toEqual([
    '  "extensionVersion": "0.1.0",', `  "protocolVersion": ${PROTOCOL_VERSION},`,
    '  "browser": "Microsoft Edge/132",', '  "network": "error",',
  ]);
  expect(JSON.parse(output).entries).toEqual(entries);
});

it("labels #23 relay comparison logs with the build ID and the nostr-auto signaling reason", () => {
  const diagnostics = createNetworkDiagnostics();
  diagnostics.setEnabled(true);
  diagnostics.record("p2p", "info", () => ({ event: "signaling-start", reason: "nostr-auto", count: 0 }));
  expect(diagnostics.snapshot()[0].details).toEqual({ event: "signaling-start", reason: "nostr-auto", count: 0 });
  const output = JSON.parse(exportNetworkDiagnostics([], {
    extensionVersion: "0.1.0", browser: "Chrome/132", network: "online", buildId: "0000000 (2026-12-01) relay:library" }));
  expect(output.buildId).toBe("0000000 (2026-12-01) relay:library");
});
