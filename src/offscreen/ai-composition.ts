import type { AiModelInfo, AiSettings } from "../shared/ai-config";
import { normalizeAiBaseUrl } from "../shared/ai-config";
import { formatMistaiError, MESSAGES_JA, MistaiError } from "@tik-choco/mistai";
import { aiHttpsPermission } from "../shared/ai-config";
import { aiTarget, hasAiConsent } from "../shared/ai-consent";
import type { AiConsent } from "../shared/ai-consent";
import { networkDiagnostics } from "../shared/network-diagnostics";
import {
  AiSongResponseError,
  filterMusicModels,
  isMusicJobModelName,
  MAX_AI_AUDIO_BYTES,
  parseAiSongResponse,
  VALID_MEDIA_JOB_ID,
  VALID_MODEL_KIND,
  validateAiAudio,
} from "../shared/ai-song-response";
import {
  COMPOSITION_TIMEOUT_MS,
  compositionHttpBytes,
  compositionHttpJson,
  compositionJson,
  CompositionRequestError,
  compositionRoomTransport,
  extractSafeErrorCodeFromText,
  MUSIC_CONTENT_WINDOW_BYTES,
} from "./ai-composition-transport";
import type {
  CompositionOaiRequest,
  CompositionOaiResponse,
  CompositionRoomRequest,
  RoomOaiModelCatalog,
} from "./ai-composition-transport";

const DEFAULT_POLL_INTERVAL_MS = 3_000;
const DEFAULT_WINDOW_RETRY_BASE_MS = 1_000;
const DELETE_TIMEOUT_MS = 5_000;
const MAX_HTTP_KIND_CACHE_ORIGINS = 16;

interface CompositionData { consent?: unknown; aiConsent?: AiConsent; settings: { ai: AiSettings }; aiRevision?: string }
interface CompositionDeps {
  getData(): CompositionData | Promise<CompositionData>;
  fetchImpl?: typeof fetch;
  roomRequest?: CompositionRoomRequest;
  roomDiscover?: (roomId: string, signal: AbortSignal) => Promise<RoomOaiModelCatalog>;
  roomResolveProvider?: (roomId: string, model: string, signal: AbortSignal) => Promise<{ providerId: string; modelInfo?: AiModelInfo }>;
  ensureRoomNode?: (signal: AbortSignal) => Promise<unknown>;
  hasHostPermission?: (origin: string) => Promise<boolean>;
  pollIntervalMs?: number;
  windowRetryBaseMs?: number;
}

class EndpointUnsupportedError extends Error {
  constructor() {
    super("endpoint unsupported");
    this.name = "EndpointUnsupportedError";
  }
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isLoopbackHttp(settings: AiSettings): boolean {
  if (settings.mode !== "http") return false;
  try {
    const { hostname } = new URL(settings.baseUrl);
    return hostname === "127.0.0.1" || hostname === "localhost";
  } catch {
    return false;
  }
}

function remoteErrorCode(error: unknown): string | undefined {
  if (!(error instanceof MistaiError) || error.code !== "REMOTE_ERROR") return;
  const code = error.details?.code;
  return typeof code === "string" ? code : undefined;
}

const REMOTE_ERROR_MESSAGES: Record<string, string> = {
  unsupported_path: "この接続先はこのエンドポイントに対応していません。",
  model_not_shared: "指定したモデルは AI Network の提供者で共有されていません。",
  request_rejected: "接続先がリクエストを拒否しました。",
  request_too_large: "データサイズが上限を超えました。",
};

function formatTunnelError(error: MistaiError): string {
  if (error.code === "REMOTE_ERROR") {
    const remoteCode = remoteErrorCode(error);
    return (remoteCode && REMOTE_ERROR_MESSAGES[remoteCode]) ?? "AI Network の提供者側でエラーが発生しました。";
  }
  return formatMistaiError(error, MESSAGES_JA, "AI の作曲応答を取得できませんでした。");
}

function isRouteUnsupported(error: unknown): boolean {
  if (remoteErrorCode(error) === "unsupported_path") return true;
  if (error instanceof CompositionRequestError) {
    if (error.code === "unsupported_path") return true;
    return (error.status === 404 || error.status === 405 || error.status === 501)
      && error.code !== "model_not_found";
  }
  return false;
}

function isModelMissing(error: unknown): boolean {
  const code = error instanceof CompositionRequestError ? error.code : remoteErrorCode(error);
  return code === "model_not_shared" || code === "model_not_found";
}

function safeRoomError(error: unknown): Error {
  if (error instanceof AiSongResponseError || error instanceof CompositionRequestError || error instanceof MistaiError) {
    return error;
  }
  return new CompositionRequestError(
    formatMistaiError(undefined, MESSAGES_JA, "AI の作曲応答を取得できませんでした。"),
  );
}

export function compositionBody(model: string, prompt: string, settings?: AiSettings): Record<string, unknown> {
  const streaming = settings?.mode === "http" && /lyria/i.test(model)
    && new URL(settings.baseUrl).hostname === "openrouter.ai";
  if (streaming) return { model, messages: [{ role: "user", content: prompt }],
    modalities: ["text", "audio"], audio: { format: "mp3" }, stream: true };
  return { model, messages: [{ role: "user", content: prompt }], modalities: ["audio"],
    ...(/lyria/i.test(model) ? { audio: { format: "mp3" } } : {}) };
}

export function createAiComposition(deps: CompositionDeps) {
  let active: AbortController | undefined;
  const room = compositionRoomTransport();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const windowRetryBaseMs = deps.windowRetryBaseMs ?? DEFAULT_WINDOW_RETRY_BASE_MS;
  const httpModelKinds = new Map<string, Map<string, AiModelInfo>>();
  const cancelled = () => new Error("作曲をキャンセルしました。");

  async function approved(): Promise<CompositionData> {
    const data = await deps.getData();
    if (!hasAiConsent(data, "composition")) throw new Error("AI 設定と接続先への送信同意を確認してください。");
    const settings = data.settings.ai;
    if (settings.mode === "http") {
      const permission = aiHttpsPermission(settings.baseUrl);
      const allowed = deps.hasHostPermission ?? (origin => chrome.permissions.contains({ origins: [origin] }));
      if (permission && !await allowed(permission)) throw new Error("AI 接続先への権限を設定してください。");
    }
    const latest = await deps.getData();
    if (!hasAiConsent(latest, "composition") || aiTarget(latest.settings.ai) !== aiTarget(settings)
      || latest.aiRevision !== data.aiRevision) throw cancelled();
    return latest;
  }

  async function operation<T>(
    task: (settings: AiSettings, signal: AbortSignal, assertApproved: () => Promise<void>) => Promise<T>,
    callerSignal?: AbortSignal,
  ): Promise<T> {
    if (active) throw new Error("作曲またはモデル一覧の取得が進行中です。");
    const controller = new AbortController();
    active = controller;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, COMPOSITION_TIMEOUT_MS);
    const interrupted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(timedOut
        ? new Error("作曲が 5 分でタイムアウトしました。") : cancelled()), { once: true });
    });
    const abort = () => controller.abort();
    callerSignal?.addEventListener("abort", abort, { once: true });
    if (callerSignal?.aborted) abort();
    try {
      return await Promise.race([interrupted, (async () => {
        const data = await approved();
        controller.signal.throwIfAborted();
        const target = aiTarget(data.settings.ai);
        const assertApproved = async () => {
          controller.signal.throwIfAborted();
          const latest = await deps.getData();
          controller.signal.throwIfAborted();
          if (!hasAiConsent(latest, "composition") || aiTarget(latest.settings.ai) !== target
            || latest.aiRevision !== data.aiRevision) throw cancelled();
        };
        if (data.settings.ai.mode === "room" && deps.ensureRoomNode) {
          await deps.ensureRoomNode(controller.signal);
          await assertApproved();
        }
        const result = await task(data.settings.ai, controller.signal, assertApproved);
        await assertApproved();
        return result;
      })()]);
    } catch (error) {
      if (error instanceof AiSongResponseError) throw error;
      if (controller.signal.aborted) throw timedOut ? new Error("作曲が 5 分でタイムアウトしました。") : cancelled();
      if (error instanceof MistaiError) throw new Error(formatTunnelError(error));
      if (error instanceof Error && /^(AI 設定|AI 接続先|作曲|音声|対応していない)/.test(error.message)) {
        throw new Error(formatMistaiError(error, MESSAGES_JA));
      }
      throw new Error(formatMistaiError(undefined, MESSAGES_JA, "AI で作曲できませんでした。接続先・モデル・応答形式を確認してください。"));
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", abort);
      if (active === controller) active = undefined;
    }
  }

  async function composeViaChatCompletions(
    settings: AiSettings,
    model: string,
    prompt: string,
    signal: AbortSignal,
    pinnedProviderId?: string,
  ) {
    const baseRoomRequest = deps.roomRequest ?? room.request;
    const roomRequest: CompositionRoomRequest = pinnedProviderId
      ? (roomId, req, reqSignal) => baseRoomRequest(roomId, { ...req, providerId: pinnedProviderId }, reqSignal)
      : baseRoomRequest;
    try {
      const raw = await compositionJson(
        settings,
        "/chat/completions",
        compositionBody(model, prompt, settings),
        signal,
        fetchImpl,
        roomRequest,
      );
      return parseAiSongResponse(raw);
    } catch (error) {
      if (isRouteUnsupported(error)) throw new EndpointUnsupportedError();
      if (error instanceof CompositionRequestError && error.status === 502 && isLoopbackHttp(settings) && !/lyria/i.test(model)) {
        throw new EndpointUnsupportedError();
      }
      if (isModelMissing(error) && settings.mode === "room") {
        throw new Error("作曲用モデルが AI Network ルームの提供者で見つかりませんでした。");
      }
      throw error;
    }
  }

  async function composeViaMusicJob(
    settings: AiSettings,
    model: string,
    prompt: string,
    signal: AbortSignal,
    assertApproved: () => Promise<void>,
    pinnedProviderId?: string,
  ) {
    const roomReq = deps.roomRequest ?? room.request;

    async function sendMusicJson(
      path: string,
      method: "GET" | "POST" | "DELETE",
      body: unknown,
      targetProviderId: string | undefined,
      reqSignal: AbortSignal,
    ): Promise<{ status: number; json: unknown; providerId?: string }> {
      if (settings.mode === "room") {
        networkDiagnostics.record("p2p", "info", () => ({ event: "request", room: "AI" }));
        const request: CompositionOaiRequest = {
          path,
          method,
          contentType: "application/json",
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          ...(targetProviderId ? { providerId: targetProviderId } : method === "POST" ? { model } : {}),
        };
        let response: CompositionOaiResponse;
        try {
          response = await roomReq(settings.roomId, request, reqSignal);
        } catch (error) {
          throw safeRoomError(error);
        }
        reqSignal.throwIfAborted();
        if (response.status < 200 || response.status >= 300) {
          const code = extractSafeErrorCodeFromText(response.body);
          throw new CompositionRequestError(
            formatMistaiError(undefined, MESSAGES_JA, "AI の作曲応答を取得できませんでした。"),
            { status: response.status, code },
          );
        }
        if (method === "DELETE" && !response.body.trim()) {
          return { status: response.status, json: {}, providerId: response.providerId };
        }
        return {
          status: response.status,
          json: JSON.parse(response.body),
          providerId: response.providerId,
        };
      }
      const res = await compositionHttpJson(settings, path, method, body, reqSignal, fetchImpl);
      return { status: res.status, json: res.json };
    }

    let jobResponse: { status: number; json: unknown; providerId?: string };
    try {
      jobResponse = await sendMusicJson("/music", "POST", { model, prompt }, pinnedProviderId, signal);
    } catch (error) {
      if (isRouteUnsupported(error)) throw new EndpointUnsupportedError();
      if (isModelMissing(error) && settings.mode === "room") {
        throw new Error("作曲用モデルが AI Network ルームの提供者で見つかりませんでした。");
      }
      throw error;
    }

    if (jobResponse.status !== 200 && jobResponse.status !== 201 && jobResponse.status !== 202) {
      throw new CompositionRequestError(
        formatMistaiError(undefined, MESSAGES_JA, "AI の作曲応答を取得できませんでした。"),
        { status: jobResponse.status },
      );
    }

    const initialJob = jobResponse.json;
    if (!initialJob || typeof initialJob !== "object" || Array.isArray(initialJob)) {
      throw new AiSongResponseError(initialJob);
    }
    let job = initialJob as Record<string, unknown>;
    if (typeof job.id !== "string" || !VALID_MEDIA_JOB_ID.test(job.id)) {
      throw new AiSongResponseError(initialJob);
    }
    const jobId = job.id;
    const jobProviderId = jobResponse.providerId ?? pinnedProviderId;
    let cleanupNeeded = true;

    const fireBestEffortDelete = async () => {
      const deleteController = new AbortController();
      const deleteTimer = setTimeout(() => deleteController.abort(), DELETE_TIMEOUT_MS);
      try {
        await sendMusicJson(`/music/${jobId}`, "DELETE", undefined, jobProviderId, deleteController.signal);
      } catch {
        // Best-effort cleanup on cancellation, timeout, or consent revocation.
      } finally {
        clearTimeout(deleteTimer);
      }
    };

    try {
      let consecutiveErrors = 0;
      while (true) {
        const status = typeof job.status === "string" ? job.status : undefined;
        if (status === "completed") break;
        if (status === "failed" || status === "cancelled" || status === "canceled") {
          cleanupNeeded = false;
          throw new Error("作曲ジョブが提供者側で失敗しました。モデルやプロンプトを確認してください。");
        }
        if (status !== "queued" && status !== "in_progress" && status !== "pending" && status !== "running" && status !== "processing") {
          cleanupNeeded = false;
          throw new AiSongResponseError(job);
        }
        await sleepAbortable(pollIntervalMs, signal);
        await assertApproved();
        try {
          const polled = await sendMusicJson(`/music/${jobId}`, "GET", undefined, jobProviderId, signal);
          if (!polled.json || typeof polled.json !== "object" || Array.isArray(polled.json)) {
            cleanupNeeded = false;
            throw new AiSongResponseError(polled.json);
          }
          job = polled.json as Record<string, unknown>;
          consecutiveErrors = 0;
        } catch (error) {
          if (signal.aborted) throw error;
          if (error instanceof CompositionRequestError && error.status === 404) {
            cleanupNeeded = false;
            throw error;
          }
          const transient = error instanceof CompositionRequestError
            && error.status !== undefined && error.status >= 500 && error.status < 600;
          if (!transient || ++consecutiveErrors > 2) throw error;
        }
      }

      await assertApproved();
      let audioBytes: Uint8Array;
      if (settings.mode === "room") {
        const chunks: Uint8Array[] = [];
        let offset = 0;
        const maxWindows = Math.ceil(MAX_AI_AUDIO_BYTES / MUSIC_CONTENT_WINDOW_BYTES) + 1;
        for (let windowIndex = 0; windowIndex < maxWindows; windowIndex++) {
          const end = offset + MUSIC_CONTENT_WINDOW_BYTES - 1;
          const contentPath = `/music/${jobId}/content?range=${offset}-${end}`;
          const maxAttempts = offset === 0 ? 1 : 3;
          let windowResponse: CompositionOaiResponse | undefined;
          for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
              const res = await roomReq(settings.roomId, {
                path: contentPath,
                method: "GET",
                contentType: "application/json",
                ...(jobProviderId ? { providerId: jobProviderId } : {}),
                responseType: "bytes",
              }, signal);
              signal.throwIfAborted();
              if (res.status >= 500 && res.status < 600) {
                throw new CompositionRequestError(
                  formatMistaiError(undefined, MESSAGES_JA, "AI の作曲応答を取得できませんでした。"),
                  { status: res.status, code: extractSafeErrorCodeFromText(res.body) },
                );
              }
              windowResponse = res;
              break;
            } catch (error) {
              if (signal.aborted) throw error;
              const safeError = safeRoomError(error);
              const remoteCode = remoteErrorCode(safeError);
              const retryable = safeError instanceof CompositionRequestError
                ? (safeError.status !== undefined && safeError.status >= 500 && safeError.status < 600)
                : !(safeError instanceof MistaiError
                  && (safeError.code === "UPSTREAM_BAD_RESPONSE"
                    || remoteCode === "request_too_large"
                    || remoteCode === "request_rejected"
                    || remoteCode === "unsupported_path"));
              if (attempt >= maxAttempts || !retryable) throw safeError;
              await sleepAbortable(attempt * windowRetryBaseMs, signal);
            }
          }
          if (!windowResponse) {
            throw new CompositionRequestError(
              formatMistaiError(undefined, MESSAGES_JA, "AI の作曲応答を取得できませんでした。"),
            );
          }
          if (windowResponse.status === 416) {
            if (offset === 0) {
              throw new CompositionRequestError(
                formatMistaiError(undefined, MESSAGES_JA, "AI の作曲応答を取得できませんでした。"),
                { status: 416 },
              );
            }
            break;
          }
          if (windowResponse.status !== 206 && !(offset === 0 && windowResponse.status === 200)) {
            throw new CompositionRequestError(
              formatMistaiError(undefined, MESSAGES_JA, "AI の作曲応答を取得できませんでした。"),
              { status: windowResponse.status, code: extractSafeErrorCodeFromText(windowResponse.body) },
            );
          }
          const chunkBytes = windowResponse.bytes ?? (windowResponse.body ? new TextEncoder().encode(windowResponse.body) : new Uint8Array(0));
          if (windowResponse.status === 206 && chunkBytes.byteLength > MUSIC_CONTENT_WINDOW_BYTES) {
            throw new CompositionRequestError(
              formatMistaiError(undefined, MESSAGES_JA, "AI の作曲応答を取得できませんでした。"),
            );
          }
          if (offset + chunkBytes.byteLength > MAX_AI_AUDIO_BYTES) {
            throw new Error("音声は 32 MiB 以下にしてください。");
          }
          if (chunkBytes.byteLength > 0) {
            chunks.push(chunkBytes);
            offset += chunkBytes.byteLength;
          }
          if (windowResponse.status === 200 || chunkBytes.byteLength < MUSIC_CONTENT_WINDOW_BYTES) {
            break;
          }
        }
        audioBytes = new Uint8Array(offset);
        let pos = 0;
        for (const chunk of chunks) {
          audioBytes.set(chunk, pos);
          pos += chunk.byteLength;
        }
      } else {
        audioBytes = await compositionHttpBytes(settings, `/music/${jobId}/content`, signal, fetchImpl);
      }

      cleanupNeeded = false;
      return { bytes: audioBytes, mime: validateAiAudio(audioBytes) };
    } finally {
      if (cleanupNeeded) void fireBestEffortDelete();
    }
  }

  return {
    start(model: string, prompt: string, signal?: AbortSignal) {
      if (!model.trim() || model.length > 200 || /[\x00-\x1f\x7f]/.test(model)) return Promise.reject(new Error("作曲用モデルを選択してください。"));
      if (!prompt.trim() || prompt.length > 500) return Promise.reject(new Error("作曲用プロンプトは 1～500 文字で入力してください。"));
      const trimmedModel = model.trim();
      const trimmedPrompt = prompt.trim();
      return operation(async (settings, opSignal, assertApproved) => {
        let pinnedProviderId: string | undefined;
        let knownKind: string | undefined;
        if (settings.mode === "room") {
          const resolve = deps.roomResolveProvider ?? (deps.roomRequest ? undefined : room.resolveProvider);
          if (resolve) {
            const resolved = await resolve(settings.roomId, trimmedModel, opSignal);
            pinnedProviderId = resolved.providerId;
            knownKind = resolved.modelInfo?.kind;
          }
        } else {
          const base = normalizeAiBaseUrl(settings.baseUrl);
          knownKind = base ? httpModelKinds.get(base)?.get(trimmedModel)?.kind : undefined;
        }
        const isOpenRouter = settings.mode === "http" && new URL(settings.baseUrl).hostname === "openrouter.ai";
        const preferMusicJob = !isOpenRouter
          && (knownKind === "music" || (knownKind === undefined && isMusicJobModelName(trimmedModel)));
        if (preferMusicJob) {
          try {
            return await composeViaMusicJob(settings, trimmedModel, trimmedPrompt, opSignal, assertApproved, pinnedProviderId);
          } catch (error) {
            if (error instanceof EndpointUnsupportedError && !opSignal.aborted) {
              return await composeViaChatCompletions(settings, trimmedModel, trimmedPrompt, opSignal, pinnedProviderId);
            }
            throw error;
          }
        }
        try {
          return await composeViaChatCompletions(settings, trimmedModel, trimmedPrompt, opSignal, pinnedProviderId);
        } catch (error) {
          if (error instanceof EndpointUnsupportedError && !opSignal.aborted && !isOpenRouter && !/lyria/i.test(trimmedModel)) {
            return await composeViaMusicJob(settings, trimmedModel, trimmedPrompt, opSignal, assertApproved, pinnedProviderId);
          }
          throw error;
        }
      }, signal);
    },
    listModels() {
      return operation(async (settings, opSignal) => {
        if (settings.mode === "room") {
          const discover = deps.roomDiscover ?? (deps.roomRequest ? undefined : room.discover);
          if (discover) {
            const catalog = await discover(settings.roomId, opSignal);
            if (catalog.hasExplicitModels) {
              return filterMusicModels(catalog.models.map(id => ({ id, ...(catalog.modelInfo[id] ?? {}) })));
            }
          }
          const raw = await compositionJson(
            settings,
            "/models",
            undefined,
            opSignal,
            fetchImpl,
            deps.roomRequest ?? room.request,
          ) as { data?: { id?: unknown; kind?: unknown; metered?: unknown }[] };
          if (!raw || !Array.isArray(raw.data)) throw new Error();
          return filterMusicModels(raw.data.slice(0, 2_000).flatMap(item =>
            typeof item?.id === "string"
              ? [{
                id: item.id,
                ...(typeof item.kind === "string" ? { kind: item.kind } : {}),
                ...(item.metered === true ? { metered: true } : {}),
              }]
              : [],
          ));
        }
        const raw = await compositionJson(
          settings,
          "/models",
          undefined,
          opSignal,
          fetchImpl,
          deps.roomRequest ?? room.request,
        ) as { data?: { id?: unknown; kind?: unknown; metered?: unknown }[] };
        if (!raw || !Array.isArray(raw.data)) throw new Error();
        const base = normalizeAiBaseUrl(settings.baseUrl);
        const kinds = new Map<string, AiModelInfo>();
        const entries = raw.data.slice(0, 2_000).flatMap(item => {
          if (typeof item?.id !== "string") return [];
          const kind = typeof item.kind === "string" && VALID_MODEL_KIND.test(item.kind) ? item.kind : undefined;
          const metered = item.metered === true ? true : undefined;
          if (kind || metered) {
            kinds.set(item.id, { ...(kind ? { kind } : {}), ...(metered ? { metered } : {}) });
          }
          return [{
            id: item.id,
            ...(kind ? { kind } : {}),
            ...(metered ? { metered } : {}),
          }];
        });
        if (base) {
          if (!httpModelKinds.has(base) && httpModelKinds.size >= MAX_HTTP_KIND_CACHE_ORIGINS) {
            const oldest = httpModelKinds.keys().next().value;
            if (oldest !== undefined) httpModelKinds.delete(oldest);
          }
          httpModelKinds.set(base, kinds);
        }
        return filterMusicModels(entries);
      });
    },
    cancel() { active?.abort(); },
    dispose() { active?.abort(); room.disconnect(); },
  };
}
