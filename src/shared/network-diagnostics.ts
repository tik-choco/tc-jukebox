import { localizedMessage as t } from "./localized-message";
import { MESSAGES_JA } from "@tik-choco/mistai";
import type { ProtocolMessage } from "@tik-choco/mistai";
import { DID_HELLO_TYPE } from "@tik-choco/mistai/identity";
import { PROTOCOL_VERSION } from "../core/constants";
import { fnv1a } from "../core/features";
import type { NetworkStatus } from "./messages";

export const NETWORK_DIAGNOSTICS_KEY = "networkDiagnosticsEnabled";
export const NETWORK_DIAGNOSTIC_LIMITS = { entries: 1_000, bytes: 512 * 1024, entryBytes: 2 * 1024 };

type Source = "background" | "offscreen";
type Kind = "p2p" | "wire" | "status" | "http" | "ai";
type Level = "info" | "warn" | "error";
type DetailValue = string | number;

export interface NetworkDiagnosticEntry {
  time: number;
  source: Source;
  kind: Kind;
  level: Level;
  details: Readonly<Record<string, DetailValue>>;
}

export type NetworkDiagnosticsRequest = {
  type: "network-diagnostics";
} & (
  | { target: Source; action: "snapshot" | "clear" }
  | { target: "background"; action: "configure"; enabled: boolean }
  | { target: "offscreen"; action: "recording"; enabled: boolean }
);

export interface NetworkDiagnosticsResult {
  enabled: boolean;
  entries: NetworkDiagnosticEntry[];
  network: NetworkStatus;
}

const statuses = ["offline", "connecting", "online", "error"];
// mistai's public ProtocolMessage discriminants and identity DID_HELLO_TYPE.
const aiMessageTypes = new Set<string>([
  "consumer_hello", "provider_hello", "llm_request", "llm_response_chunk", "llm_response_done", "llm_error",
  "raft_message", "tts_request", "tts_response", "stt_request", "stt_response", "voice_error",
  "oai_request", "oai_response", "oai_error", DID_HELLO_TYPE,
] satisfies (ProtocolMessage["type"] | typeof DID_HELLO_TYPE)[]);
// MESSAGES_JA.errors is a public Record<MistaiErrorCode, string>.
const mistaiErrorCodes = new Set(Object.keys(MESSAGES_JA.errors));
// Fixed wire and HTTP codes from mistl a8b4bb1, src/ai/{protocol,provider,api_server,oai_tunnel,relay}.rs,
// including src/authz/mod.rs denials forwarded by those handlers and the fixed upstream test fixtures.
const mistlErrorCodes = new Set([
  "forbidden", "image_fetch_failed", "invalid_request", "invalid_value", "invalid_voice", "missing_required_parameter",
  "model_not_allowed", "model_not_found", "model_not_shared", "not_found", "request_rejected", "request_too_large",
  "response_too_large", "scope_required", "tools_unsupported", "unauthorized", "unsupported_path", "unsupported_service",
  "usage_limit_exceeded",
]);
const compositionErrorKinds = [
  "mistai", "composition-request", "response-format", "audio-validation", "timeout", "aborted", "type-error", "other",
] as const;
export type CompositionErrorKind = typeof compositionErrorKinds[number];
const knownCompositionErrorKinds = new Set<string>(compositionErrorKinds);
const compositionErrorTypes = new Set([
  "Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError", "AggregateError",
  "AbortError", "TimeoutError",
]);

const allowedStrings = {
  event: ["initialization-start", "initialization-ready", "initialization-failed", "signaling-start", "join-start", "joined",
    "join-failed", "leave", "retry", "peer-connected", "peer-disconnected", "topology", "aoi-entered", "aoi-left",
    "all-connections-lost", "room-join-failed", "send", "send-failed", "receive", "rejected", "network-status", "event",
    "transition", "state", "request", "ignored", "composition-progress", "composition-error", "peer-path"],
  room: ["GLOBAL", "pair", "invite", "outgoing", "AI", "listen"],
  kind: ["overlay", "neighbors", "refresh", "position", "aoi-nodes"],
  direction: ["in", "out", "receive", "send", "inbound", "outbound"],
  messageType: ["hello", "list-req", "list", "gai-list-req", "gai-list", "gai-fetch", "gai-chunk", "friend-hello",
    "friend-req", "friend-approved", "friend-sealed", "friend-ok", "friend-no", "friend-req-ack", "friend-bye",
    "lib-req", "lib", "rev", "listen-invite", "ai-song-offer", "ai-song-fetch", "ai-song-ack", "ai-song-chunk", "ai-song-cancel", "ai-song-revoke",
    "unknown"],
  reason: ["format", "version", "length", "sender", "queue-limit", "rate-limit", "invalid-relay-frame", "relay-disconnected", "rejoin-connected", "rejoin-cooldown", "authentication", "clock", "stale-revision", "join-timeout",
    "network-disabled", "start-failed", "lock-unavailable", "nostr-auto", "global-joining", "global-joined", "global-left", "global-join-failed",
    "offscreen-start-failed", "all-connections-lost", "offscreen-start", "offscreen-sync-failed", "offscreen-reported",
    "recording-enabled", "worker-start", "global-disabled", "ok", "http-4xx", "http-5xx", "http-status", "timeout", "aborted",
    "network-or-cors", "network-error", "origin-not-allowed"],
  status: statuses,
  previousStatus: statuses,
  candidateType: ["host", "srflx", "prflx", "relay"],
  localCandidateType: ["host", "srflx", "prflx", "relay"],
  remoteCandidateType: ["host", "srflx", "prflx", "relay"],
  connection: ["direct", "relayed"],
  host: ["accounts.spotify.com", "api.spotify.com", "open.spotify.com", "www.youtube.com", "itunes.apple.com", "musicbrainz.org",
    "lrclib.net", "data.tik-choco.com", "api.openai.com", "custom-endpoint", "local-endpoint"],
  path: ["spotify-token", "spotify-profile", "spotify-top-tracks", "spotify-embed", "youtube-oembed", "youtube-search", "itunes-search",
    "musicbrainz-artist", "musicbrainz-recording", "lyrics-get", "lyrics-search", "relay-list", "ai-models", "ai-chat", "other"],
  method: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "OTHER"],
};
const numericFields = ["bytes", "count", "delayMs", "durationMs", "statusCode", "suppressed"];

export function sanitizeDiagnosticHost(hostname: string): string {
  return allowedStrings.host.includes(hostname) ? hostname : "custom-endpoint";
}

export function sanitizeDiagnosticMessageType(value: unknown, roomAi = false): string {
  if (typeof value !== "string") return "unknown";
  const valid = roomAi ? aiMessageTypes.has(value) : allowedStrings.messageType.includes(value);
  return valid ? value : "unknown";
}

export function sanitizeDiagnosticCode(value: unknown): string {
  return typeof value === "string" && (mistaiErrorCodes.has(value) || mistlErrorCodes.has(value)) ? value : "other";
}

const safeErrors: Readonly<Record<string, string>> = {
  AbortError: t("networkDiagnosticsOperationInterrupted"),
  TimeoutError: t("networkDiagnosticsConnectionTimedOut"),
  NetworkError: t("networkDiagnosticsNetworkConnectionFailed"),
  NotAllowedError: t("networkDiagnosticsOperationDenied"),
  SecurityError: t("networkDiagnosticsTheBrowserRestrictedThisOperation"),
  InvalidStateError: t("networkDiagnosticsTheCurrentConnectionStatePreventedThisOperation"),
  NotSupportedError: t("networkDiagnosticsTheBrowserDoesNotSupportThisOperation"),
  OperationError: t("networkDiagnosticsConnectionOperationFailed"),
  TypeError: t("networkDiagnosticsCouldNotProcessTheConnectionRequestOrResponse"),
};

// Allow only approved diagnostic values. Free-form errors, URLs and payloads never enter the buffer.
function sanitizeDetails(kind: Kind, input: Record<string, unknown>, peerSalt: () => string): Record<string, DetailValue> {
  const details: Record<string, DetailValue> = {};
  for (const [field, values] of Object.entries(allowedStrings)) {
    const value = input[field];
    if (typeof value === "string" && values.includes(value)) details[field] = value;
  }
  for (const field of numericFields) {
    const value = input[field];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 0xffffffff) details[field] = Math.round(value);
  }
  const roomAi = kind === "wire" && input.room === "AI";
  if (roomAi) details.messageType = sanitizeDiagnosticMessageType(input.messageType, true);
  if (kind === "ai" && input.event === "composition-progress") {
    const { stage, progress } = input;
    if (stage === "polling" || stage === "downloading" || stage === "completed") details.stage = stage;
    if (typeof progress === "number" && progress >= 0 && progress <= 1) details.progress = progress;
  }
  const compositionError = kind === "ai" && input.event === "composition-error";
  if (compositionError || (roomAi && details.messageType === "llm_error" && (input.direction === "receive" || input.direction === "in"))) {
    if (input.code !== undefined) details.code = sanitizeDiagnosticCode(input.code);
  }
  if (compositionError) {
    const { errorKind, errorType, statusCode } = input;
    details.errorKind = typeof errorKind === "string" && knownCompositionErrorKinds.has(errorKind) ? errorKind : "other";
    if (typeof errorType === "string" && compositionErrorTypes.has(errorType)) details.errorType = errorType;
    if (typeof statusCode !== "number" || !Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) {
      delete details.statusCode;
    }
  }
  if (typeof input.peerId === "string" && input.peerId.length && input.peerId.length <= 1_024) {
    details.peer = fnv1a(`${peerSalt()}\0${input.peerId}`).toString(16).padStart(8, "0");
  }
  if (!compositionError && input.error !== undefined) {
    const name = input.error instanceof Error ? input.error.name : "";
    const known = Object.hasOwn(safeErrors, name);
    details.errorType = known ? name : "Error";
    details.message = known ? safeErrors[name] : t("networkDiagnosticsConnectionFailed");
  }
  return details;
}

type BufferedEntry = { entry: NetworkDiagnosticEntry; bytes: number };

export function createNetworkDiagnostics(limits = NETWORK_DIAGNOSTIC_LIMITS, now = Date.now) {
  let enabled = false;
  let source: Source = "background";
  let generation = 0;
  let buffer: (BufferedEntry | undefined)[] = [];
  let head = 0;
  let length = 0;
  let bytes = 0;
  let encoder: TextEncoder | undefined;
  let salt: string | undefined;
  const peerSalt = () => salt ??= crypto.randomUUID();

  function clear() {
    generation++;
    buffer = [];
    head = length = bytes = 0;
    salt = undefined;
  }

  return {
    get enabled() { return enabled; },
    get generation() { return generation; },
    setSource(value: Source) { source = value; },
    setEnabled(value: boolean) {
      if (value === enabled) return;
      enabled = value;
      if (!enabled) clear();
    },
    clear,
    record(kind: Kind, level: Level, build: () => Record<string, unknown>) {
      if (!enabled) return;
      try {
        const entry = { time: now(), source, kind, level, details: sanitizeDetails(kind, build(), peerSalt) };
        const size = (encoder ??= new TextEncoder()).encode(JSON.stringify(entry)).byteLength;
        if (size > limits.entryBytes || size > limits.bytes || limits.entries < 1) return;
        while (length === limits.entries || bytes + size > limits.bytes) {
          bytes -= buffer[head]!.bytes;
          buffer[head] = undefined;
          head = (head + 1) % limits.entries;
          length--;
        }
        buffer[(head + length) % limits.entries] = { entry, bytes: size };
        length++;
        bytes += size;
      } catch { /* Diagnostic failures must not interrupt the application. */ }
    },
    snapshot(): NetworkDiagnosticEntry[] {
      return Array.from({ length }, (_, index) => buffer[(head + index) % limits.entries]!.entry);
    },
  };
}

export const networkDiagnostics = createNetworkDiagnostics();

export function watchNetworkDiagnosticSettings(storage: typeof chrome.storage, setEnabled: (enabled: boolean) => void) {
  let developer: boolean | undefined;
  let optedIn: boolean | undefined;
  const isDeveloper = (value: unknown) => (value as { showDeveloperInfo?: unknown } | null)?.showDeveloperInfo === true;
  const apply = () => setEnabled(developer === true && optedIn === true);
  storage.onChanged?.addListener((changes, area) => {
    if (area !== "local" || (!changes.settings && !changes[NETWORK_DIAGNOSTICS_KEY])) return;
    if (changes.settings) developer = isDeveloper(changes.settings.newValue);
    if (changes[NETWORK_DIAGNOSTICS_KEY]) optedIn = changes[NETWORK_DIAGNOSTICS_KEY].newValue === true;
    apply();
  });
  const ready = storage.local.get(["settings", NETWORK_DIAGNOSTICS_KEY]).then(stored => {
    developer ??= isDeveloper(stored.settings);
    optedIn ??= stored[NETWORK_DIAGNOSTICS_KEY] === true;
    apply();
  }, () => { /* A later storage change can supply the settings. */ });
  return { ready, get developer() { return developer === true; }, setOptIn(value: boolean) { optedIn = value; apply(); } };
}

let settingsMonitor: ReturnType<typeof watchNetworkDiagnosticSettings> | undefined;

export function initializeNetworkDiagnostics(onRecordingChange: (enabled: boolean) => void): Promise<void> {
  networkDiagnostics.setSource("background");
  settingsMonitor = watchNetworkDiagnosticSettings(chrome.storage, enabled => {
    if (enabled === networkDiagnostics.enabled) return;
    networkDiagnostics.setEnabled(enabled);
    onRecordingChange(enabled);
  });
  return settingsMonitor.ready;
}

export async function configureNetworkDiagnostics(enabled: boolean): Promise<void> {
  if (!settingsMonitor?.developer) return;
  await chrome.storage.local.set({ [NETWORK_DIAGNOSTICS_KEY]: enabled });
  settingsMonitor.setOptIn(enabled);
}

type BrowserVersionSource = Pick<Navigator, "userAgent"> & {
  userAgentData?: { brands: readonly { brand: string; version: string }[] };
};

export function diagnosticBrowserVersion(browser: BrowserVersionSource): string {
  for (const brand of ["Microsoft Edge", "Google Chrome", "Chromium"]) {
    const version = browser.userAgentData?.brands.find(item => item.brand === brand)?.version;
    if (version && /^\d{1,4}(?:\.\d{1,9}){0,3}$/.test(version)) return `${brand}/${version}`;
  }
  const ua = browser.userAgent;
  const match = /\b(?:Edg|OPR)\/\d{1,4}(?:\.\d{1,9}){0,3}\b/.exec(ua)
    ?? /\b(?:Chrome|Chromium|Firefox)\/\d{1,4}(?:\.\d{1,9}){0,3}\b/.exec(ua);
  return match?.[0] ?? "unknown";
}

export function exportNetworkDiagnostics(entries: readonly NetworkDiagnosticEntry[], metadata: {
  extensionVersion: string;
  browser: string;
  network: NetworkStatus;
  buildId?: string;
}): string {
  return JSON.stringify({ extensionVersion: metadata.extensionVersion, protocolVersion: PROTOCOL_VERSION,
    ...(metadata.buildId ? { buildId: metadata.buildId } : {}),
    browser: metadata.browser, network: metadata.network, entries }, null, 2);
}
