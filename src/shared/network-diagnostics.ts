import { PROTOCOL_VERSION } from "../core/constants";
import { fnv1a } from "../core/features";
import type { NetworkStatus } from "./messages";

export const NETWORK_DIAGNOSTICS_KEY = "networkDiagnosticsEnabled";
export const NETWORK_DIAGNOSTIC_LIMITS = { entries: 1_000, bytes: 512 * 1024, entryBytes: 2 * 1024 };

type Source = "background" | "offscreen";
type Kind = "p2p" | "wire" | "status" | "http";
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
const allowedStrings = {
  event: ["initialization-start", "initialization-ready", "initialization-failed", "signaling-start", "join-start", "joined",
    "join-failed", "leave", "retry", "peer-connected", "peer-disconnected", "topology", "aoi-entered", "aoi-left",
    "all-connections-lost", "room-join-failed", "send", "send-failed", "receive", "rejected", "network-status", "event",
    "transition", "state", "request"],
  room: ["GLOBAL", "pair", "invite", "outgoing", "AI"],
  direction: ["in", "out", "receive", "send", "inbound", "outbound"],
  messageType: ["hello", "list-req", "list", "gai-list-req", "gai-list", "gai-fetch", "gai-chunk", "friend-hello",
    "friend-req", "friend-approved", "friend-sealed", "friend-ok", "friend-no", "friend-req-ack", "friend-bye",
    "lib-req", "lib", "rev", "ai-song-offer", "ai-song-fetch", "ai-song-ack", "ai-song-chunk", "ai-song-cancel", "ai-song-revoke",
    "consumer_hello", "provider_hello", "llm_request", "llm_response_chunk", "llm_response_done", "llm_error", "unknown"],
  reason: ["format", "version", "length", "sender", "queue-limit", "rate-limit", "authentication", "stale-revision", "join-timeout",
    "network-disabled", "start-failed", "lock-unavailable", "nostr", "global-joining", "global-joined", "global-left", "global-join-failed",
    "offscreen-start-failed", "all-connections-lost", "offscreen-start", "offscreen-sync-failed", "offscreen-reported",
    "recording-enabled", "worker-start", "global-disabled", "ok", "http-4xx", "http-5xx", "http-status", "timeout", "aborted",
    "network-or-cors", "network-error", "origin-not-allowed"],
  status: statuses,
  previousStatus: statuses,
  candidateType: ["host", "srflx", "prflx", "relay"],
  host: ["accounts.spotify.com", "api.spotify.com", "open.spotify.com", "www.youtube.com", "itunes.apple.com", "musicbrainz.org",
    "lrclib.net", "data.tik-choco.com", "api.openai.com", "custom-endpoint", "local-endpoint"],
  path: ["spotify-token", "spotify-profile", "spotify-top-tracks", "spotify-embed", "youtube-oembed", "youtube-search", "itunes-search",
    "musicbrainz-artist", "lyrics-get", "lyrics-search", "relay-list", "ai-models", "ai-chat", "other"],
  method: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "OTHER"],
};
const numericFields = ["bytes", "count", "delayMs", "durationMs", "statusCode"];

export function sanitizeDiagnosticHost(hostname: string): string {
  return allowedStrings.host.includes(hostname) ? hostname : "custom-endpoint";
}

export function sanitizeDiagnosticMessageType(value: unknown): string {
  return typeof value === "string" && allowedStrings.messageType.includes(value) ? value : "unknown";
}

const safeErrors: Readonly<Record<string, string>> = {
  AbortError: "処理が中断されました。",
  TimeoutError: "接続がタイムアウトしました。",
  NetworkError: "ネットワーク接続に失敗しました。",
  NotAllowedError: "操作が許可されませんでした。",
  SecurityError: "ブラウザーが操作を制限しました。",
  InvalidStateError: "現在の接続状態では操作できませんでした。",
  NotSupportedError: "ブラウザーが操作に対応していません。",
  OperationError: "接続操作に失敗しました。",
  TypeError: "接続の要求または応答を処理できませんでした。",
};

// Allow only approved diagnostic values. Free-form errors, URLs and payloads never enter the buffer.
function sanitizeDetails(input: Record<string, unknown>, peerSalt: () => string): Record<string, DetailValue> {
  const details: Record<string, DetailValue> = {};
  for (const [field, values] of Object.entries(allowedStrings)) {
    const value = input[field];
    if (typeof value === "string" && values.includes(value)) details[field] = value;
  }
  for (const field of numericFields) {
    const value = input[field];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 0xffffffff) details[field] = Math.round(value);
  }
  if (typeof input.peerId === "string" && input.peerId.length && input.peerId.length <= 1_024) {
    details.peer = fnv1a(`${peerSalt()}\0${input.peerId}`).toString(16).padStart(8, "0");
  }
  if (input.error !== undefined) {
    const name = input.error instanceof Error ? input.error.name : "";
    const known = Object.hasOwn(safeErrors, name);
    details.errorType = known ? name : "Error";
    details.message = known ? safeErrors[name] : "接続処理に失敗しました。";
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
        const entry = { time: now(), source, kind, level, details: sanitizeDetails(build(), peerSalt) };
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
}): string {
  return JSON.stringify({ extensionVersion: metadata.extensionVersion, protocolVersion: PROTOCOL_VERSION,
    browser: metadata.browser, network: metadata.network, entries }, null, 2);
}
