import { diagnosticFetch } from "../shared/diagnostic-fetch";
import { formatMistaiError, MESSAGES_JA, MistaiError } from "@tik-choco/mistai";
import { networkDiagnostics } from "../shared/network-diagnostics";
import { normalizeAiBaseUrl } from "../shared/ai-config";
import type { AiSettings } from "../shared/ai-config";
import { AiSongResponseError, MAX_AI_AUDIO_BYTES } from "../shared/ai-song-response";
import { createCompositionOaiTunnel } from "./ai-composition-oai-tunnel";
import type {
  CompositionOaiRequest,
  CompositionOaiResponse,
  RoomOaiModelCatalog,
} from "./ai-composition-oai-tunnel";
import { readCompositionSse } from "./ai-composition-sse";

export const COMPOSITION_TIMEOUT_MS = 300_000;
export const MUSIC_CONTENT_WINDOW_BYTES = 8 * 1024 * 1024;
const MAX_JSON_BYTES = Math.ceil(MAX_AI_AUDIO_BYTES / 3) * 4 + 1_048_576;
const MAX_ERROR_BODY_BYTES = 65_536;
const SAFE_ERROR_CODE = /^[a-z0-9_-]{1,64}$/i;

export type CompositionRoomResponse = CompositionOaiResponse;
export type CompositionRoomRequest = (
  roomId: string,
  request: CompositionOaiRequest,
  signal: AbortSignal,
) => Promise<CompositionRoomResponse>;
export type { CompositionOaiRequest, CompositionOaiResponse, RoomOaiModelCatalog };

export class CompositionRequestError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, options?: { status?: number; code?: string }) {
    super(message);
    this.name = "CompositionRequestError";
    this.status = options?.status;
    this.code = options?.code;
  }
}

function defaultTransportError(options?: { status?: number; code?: string }): CompositionRequestError {
  return new CompositionRequestError(
    formatMistaiError(undefined, MESSAGES_JA, "AI の作曲応答を取得できませんでした。"),
    options,
  );
}

export function extractSafeErrorCode(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const error = (raw as { error?: unknown }).error;
  if (!error || typeof error !== "object" || Array.isArray(error)) return;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && SAFE_ERROR_CODE.test(code) ? code : undefined;
}

export function extractSafeErrorCodeFromText(text: string): string | undefined {
  if (!text || text.length > MAX_ERROR_BODY_BYTES) return;
  try {
    return extractSafeErrorCode(JSON.parse(text));
  } catch {
    return;
  }
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

/** A dedicated tunnel shares mistseed's node and allows the full composition deadline. */
export function compositionRoomTransport(ensureRoomNode?: (signal: AbortSignal) => Promise<unknown>) {
  const tunnel = createCompositionOaiTunnel({ requestTimeoutMs: COMPOSITION_TIMEOUT_MS });
  const prepare = async (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (ensureRoomNode) {
      await raceAbort(ensureRoomNode(signal), signal);
      signal.throwIfAborted();
    }
  };
  return {
    request: async (room: string, request: CompositionOaiRequest, signal: AbortSignal): Promise<CompositionRoomResponse> => {
      await prepare(signal);
      return tunnel.request(room, request, signal);
    },
    discover: async (room: string, signal: AbortSignal): Promise<RoomOaiModelCatalog> => {
      await prepare(signal);
      return tunnel.discover(room, signal);
    },
    resolveProvider: async (room: string, model: string | undefined, signal: AbortSignal) => {
      await prepare(signal);
      return tunnel.resolveProvider(room, model, signal);
    },
    disconnect: () => { tunnel.disconnect(); },
  };
}

async function readBoundedBytes(
  response: Response,
  limit: number,
  signal: AbortSignal,
  overflowMessage?: string,
): Promise<Uint8Array> {
  if (Number(response.headers.get("content-length")) > limit) {
    throw overflowMessage ? new Error(overflowMessage) : defaultTransportError({ status: response.status });
  }
  if (!response.body) {
    throw defaultTransportError({ status: response.status });
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > limit) {
        throw overflowMessage ? new Error(overflowMessage) : defaultTransportError({ status: response.status });
      }
      chunks.push(chunk.value);
    }
    signal.throwIfAborted();
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function readSafeHttpErrorCode(response: Response, signal: AbortSignal): Promise<string | undefined> {
  try {
    if (!response.body) return;
    const bytes = await readBoundedBytes(response, MAX_ERROR_BODY_BYTES, signal);
    return extractSafeErrorCodeFromText(new TextDecoder().decode(bytes));
  } catch (error) {
    if (signal.aborted) throw error;
    return;
  }
}

function normalizeCompositionError(error: unknown): Error {
  if (error instanceof AiSongResponseError || error instanceof CompositionRequestError || error instanceof MistaiError) {
    return error;
  }
  if (error instanceof Error && (error.message === "音声は 32 MiB 以下にしてください。" || error.message === "音声のストリームが途中で切れました。")) {
    return error;
  }
  return defaultTransportError();
}

export async function compositionHttpJson(
  settings: AiSettings,
  path: string,
  method: "GET" | "POST" | "DELETE",
  body: unknown,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: number; json: unknown }> {
  const base = normalizeAiBaseUrl(settings.baseUrl);
  if (!base) throw defaultTransportError();
  const jsonBody = body === undefined ? undefined : JSON.stringify(body);
  try {
    const response = await diagnosticFetch(`${base}${path}`, {
      method,
      ...(jsonBody !== undefined ? { body: jsonBody } : {}),
      signal,
      redirect: "error",
      credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}),
      },
    }, fetchImpl);
    if (!response.ok) {
      const code = await readSafeHttpErrorCode(response, signal);
      throw defaultTransportError({ status: response.status, code });
    }
    if (path === "/chat/completions" && response.headers.get("content-type")?.includes("text/event-stream")) {
      return { status: response.status, json: await readCompositionSse(response, signal) };
    }
    if (response.status === 204 || (method === "DELETE" && !response.body)) {
      return { status: response.status, json: {} };
    }
    const limit = path === "/models" ? 1_048_576 : MAX_JSON_BYTES;
    const bytes = await readBoundedBytes(response, limit, signal);
    const text = new TextDecoder().decode(bytes);
    if (method === "DELETE" && !text.trim()) {
      return { status: response.status, json: {} };
    }
    return { status: response.status, json: JSON.parse(text) };
  } catch (error) {
    throw normalizeCompositionError(error);
  }
}

export async function compositionHttpBytes(
  settings: AiSettings,
  path: string,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array> {
  const base = normalizeAiBaseUrl(settings.baseUrl);
  if (!base) throw defaultTransportError();
  try {
    const response = await diagnosticFetch(`${base}${path}`, {
      method: "GET",
      signal,
      redirect: "error",
      credentials: "omit",
      headers: {
        ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}),
      },
    }, fetchImpl);
    if (!response.ok) {
      const code = await readSafeHttpErrorCode(response, signal);
      throw defaultTransportError({ status: response.status, code });
    }
    return await readBoundedBytes(response, MAX_AI_AUDIO_BYTES, signal, "音声は 32 MiB 以下にしてください。");
  } catch (error) {
    throw normalizeCompositionError(error);
  }
}

export async function compositionJson(
  settings: AiSettings,
  path: "/models" | "/chat/completions",
  body: unknown,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  roomRequest: CompositionRoomRequest,
): Promise<unknown> {
  const method = path === "/models" ? "GET" : "POST";
  const json = body === undefined ? undefined : JSON.stringify(body);
  try {
    if (settings.mode === "room") {
      networkDiagnostics.record("p2p", "info", () => ({ event: "request", room: "AI" }));
      const response = await roomRequest(settings.roomId, { path, method, contentType: "application/json", body: json }, signal);
      signal.throwIfAborted();
      if (response.status < 200 || response.status >= 300) {
        const code = extractSafeErrorCodeFromText(response.body);
        throw defaultTransportError({ status: response.status, code });
      }
      if (response.body.length > MAX_JSON_BYTES) throw defaultTransportError({ status: response.status });
      return JSON.parse(response.body);
    }
    return (await compositionHttpJson(settings, path, method, body, signal, fetchImpl)).json;
  } catch (error) {
    throw normalizeCompositionError(error);
  }
}
