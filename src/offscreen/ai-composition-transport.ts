import { diagnosticFetch } from "../shared/diagnostic-fetch";
import { sanitizeDiagnosticCode } from "../shared/network-diagnostics";
import { createRoomConsumers, formatMistaiError, MESSAGES_JA, MistaiError } from "@tik-choco/mistai";
import type { RoomConsumers } from "@tik-choco/mistai";
import { createMemoryLlmConfigStore } from "@tik-choco/mistai/llm-config";
import { createSharedMistaiNode } from "@tik-choco/mistseed";
import { normalizeAiBaseUrl } from "../shared/ai-config";
import type { AiSettings } from "../shared/ai-config";
import { AiSongResponseError, MAX_AI_AUDIO_BYTES } from "../shared/ai-song-response";
import type { MusicModelEntry } from "../shared/ai-song-response";
import { readCompositionSse } from "./ai-composition-sse";
import { isMistlOriginDenied, MistlOriginNotAllowedError } from "../shared/ai-errors";

export const CHAT_COMPOSITION_TIMEOUT_MS = 300_000;
const MAX_JSON_BYTES = Math.ceil(MAX_AI_AUDIO_BYTES / 3) * 4 + 1_048_576;
const MAX_ERROR_BODY_BYTES = 65_536;
// mistl providers answer consumer_hello from the same peer at most once every 5 seconds.
// AI consumers on this page share one node, so they look like one peer.
export const HELLO_REPLY_INTERVAL_MS = 5_000;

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
  return code === undefined ? undefined : sanitizeDiagnosticCode(code);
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

/** A composition scope owns one room. Public mistai consumers share the page's mistseed node. */
export function compositionRoomTransport(roomId: string) {
  const room = roomId.trim();
  let consumers: RoomConsumers | undefined;
  let connected = false;
  const client = () => {
    connected = true;
    return consumers ??= createRoomConsumers(createSharedMistaiNode, {
      store: createMemoryLlmConfigStore(),
      strictModel: true, retry: false,
    });
  };
  return {
    requestMusic: (...args: Parameters<RoomConsumers["requestMusic"]>) => client().requestMusic(...args),
    deleteJob: (...args: Parameters<RoomConsumers["deleteJob"]>) => client().deleteJob(...args),
    async discover(signal: AbortSignal): Promise<MusicModelEntry[]> {
      signal.throwIfAborted();
      const consumer = client().roomConsumer(room);
      await raceAbort(consumer.connect(room), signal);
      return new Promise((resolve, reject) => {
        let settle: ReturnType<typeof setTimeout> | undefined;
        let unsubscribe = () => {};
        const finish = (error?: unknown) => {
          clearTimeout(timeout);
          clearTimeout(settle);
          unsubscribe();
          signal.removeEventListener("abort", abort);
          if (error) { reject(error); return; }
          const status = consumer.status;
          if (status.phase !== "connected") { reject(defaultTransportError()); return; }
          const models = new Map<string, MusicModelEntry>();
          for (const provider of status.providers) {
            if (!provider.services.includes("oai")) continue;
            for (const id of provider.models ?? []) {
              const previous = models.get(id);
              const info = provider.modelInfo?.[id];
              models.set(id, { id,
                ...(previous?.kind === "music" || info?.kind === "music" ? { kind: "music" } : {}),
                ...(previous?.metered || info?.metered ? { metered: true } : {}),
              });
            }
          }
          resolve([...models.values()].filter(model => model.kind === "music"));
        };
        const abort = () => finish(new DOMException("Aborted", "AbortError"));
        const timeout = setTimeout(() => finish(defaultTransportError()), 10_000);
        const update = () => {
          const status = consumer.status;
          if (status.phase === "connected" && status.providers.some(provider => provider.services.includes("oai")) && settle === undefined) {
            settle = setTimeout(() => finish(), 500);
          }
        };
        unsubscribe = consumer.onStatusChange(update);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort(); else update();
      });
    },
    disconnect() {
      if (!connected) return;
      connected = false;
      consumers?.disconnectRoom(room);
    },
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
  if (error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError
    || error instanceof URIError || error instanceof EvalError || error instanceof AggregateError
    || error instanceof DOMException) return error;
  if (error instanceof SyntaxError) return new AiSongResponseError(undefined);
  if (error instanceof AiSongResponseError || error instanceof CompositionRequestError || error instanceof MistaiError || error instanceof MistlOriginNotAllowedError) {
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
      if (await isMistlOriginDenied(response, base, signal)) throw new MistlOriginNotAllowedError();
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
      if (await isMistlOriginDenied(response, base, signal)) throw new MistlOriginNotAllowedError();
      const code = await readSafeHttpErrorCode(response, signal);
      throw defaultTransportError({ status: response.status, code });
    }
    return await readBoundedBytes(response, MAX_AI_AUDIO_BYTES, signal, "音声は 32 MiB 以下にしてください。");
  } catch (error) {
    throw normalizeCompositionError(error);
  }
}
