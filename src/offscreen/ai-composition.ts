import type { AiModelInfo, AiSettings } from "../shared/ai-config";
import { normalizeAiBaseUrl } from "../shared/ai-config";
import { formatMistaiError, MESSAGES_JA, MistaiError } from "@tik-choco/mistai";
import { aiHttpsPermission } from "../shared/ai-config";
import { aiTarget, hasAiConsent } from "../shared/ai-consent";
import type { AiConsent } from "../shared/ai-consent";
import { networkDiagnostics } from "../shared/network-diagnostics";
import { MistlOriginNotAllowedError, redactMistaiError } from "../shared/ai-errors";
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
  CompositionRequestError,
  compositionRoomTransport,
} from "./ai-composition-transport";
import type { JobHandle, OaiMediaProgress, RoomConsumers } from "@tik-choco/mistai";
import type { MusicModelEntry } from "../shared/ai-song-response";

/** Throws when cancelled or no longer approved; `holds` checks consent and destination only, ignoring cancellation. */
type ApprovalCheck = (() => Promise<void>) & { holds: () => Promise<boolean> };

const DEFAULT_POLL_INTERVAL_MS = 3_000;
const DELETE_TIMEOUT_MS = 5_000;
const MAX_HTTP_KIND_CACHE_ORIGINS = 16;

interface CompositionData { consent?: unknown; aiConsent?: AiConsent; settings: { ai: AiSettings }; aiRevision?: string }
interface CompositionDeps {
  getData(): CompositionData | Promise<CompositionData>;
  fetchImpl?: typeof fetch;
  roomClient?: Pick<RoomConsumers, "requestMusic" | "deleteJob">;
  ensureRoomNode?: (signal: AbortSignal) => Promise<unknown>;
  hasHostPermission?: (origin: string) => Promise<boolean>;
  pollIntervalMs?: number;
  subscribeApprovalChanges?: (listener: () => void) => () => void;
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

function isRouteUnsupported(error: unknown): boolean {
  if (error instanceof CompositionRequestError) {
    if (error.code === "unsupported_path") return true;
    return (error.status === 404 || error.status === 405 || error.status === 501)
      && error.code !== "model_not_found";
  }
  return false;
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
  const fetchImpl = deps.fetchImpl ?? fetch;
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const httpModelKinds = new Map<string, Map<string, AiModelInfo>>();
  const cancelled = () => new Error("作曲をキャンセルしました。");

  async function approved(): Promise<CompositionData> {
    const data = await deps.getData();
    if (!hasAiConsent(data, "composition")) throw new Error("AI 設定と接続先への送信同意を確認してください。");
    const settings = data.settings.ai;
    const target = aiTarget(settings);
    const revision = data.aiRevision;
    if (settings.mode === "http") {
      const permission = aiHttpsPermission(settings.baseUrl);
      const allowed = deps.hasHostPermission ?? (origin => chrome.permissions.contains({ origins: [origin] }));
      if (permission && !await allowed(permission)) throw new Error("AI 接続先への権限を設定してください。");
    }
    const latest = await deps.getData();
    if (!hasAiConsent(latest, "composition") || aiTarget(latest.settings.ai) !== target
      || latest.aiRevision !== revision) throw cancelled();
    return latest;
  }

  async function operation<T>(
    task: (settings: AiSettings, signal: AbortSignal, assertApproved: ApprovalCheck) => Promise<T>,
    callerSignal?: AbortSignal,
  ): Promise<T> {
    if (active) throw new Error("作曲またはモデル一覧の取得が進行中です。");
    const controller = new AbortController();
    let unsubscribeApproval: (() => void) | undefined;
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
        const revision = data.aiRevision;
        const holds = async () => {
          const latest = await deps.getData();
          return hasAiConsent(latest, "composition") && aiTarget(latest.settings.ai) === target && latest.aiRevision === revision;
        };
        const assertApproved: ApprovalCheck = Object.assign(async () => {
          controller.signal.throwIfAborted();
          const ok = await holds();
          controller.signal.throwIfAborted();
          if (!ok) throw cancelled();
        }, { holds });
        if (data.settings.ai.mode === "room" && deps.ensureRoomNode) {
          await deps.ensureRoomNode(controller.signal);
          await assertApproved();
        }
        unsubscribeApproval = deps.subscribeApprovalChanges?.(() => {
          void assertApproved().catch(() => controller.abort());
        });
        await assertApproved();
        const result = await task(data.settings.ai, controller.signal, assertApproved);
        await assertApproved();
        return result;
      })()]);
    } catch (error) {
      if (error instanceof AiSongResponseError) throw error;
      if (controller.signal.aborted) throw timedOut ? new Error("作曲が 5 分でタイムアウトしました。") : cancelled();
      if (error instanceof MistlOriginNotAllowedError) throw error;
      if (error instanceof MistaiError) {
        if (error.code === "REQUEST_TOO_LARGE") throw new Error("音声は 32 MiB 以下にしてください。");
        throw new Error(formatMistaiError(redactMistaiError(error), MESSAGES_JA, "AI の作曲応答を取得できませんでした。"));
      }
      if (error instanceof Error && /^(AI 設定|AI 接続先|作曲|音声|対応していない)/.test(error.message)) {
        throw new Error(formatMistaiError(error, MESSAGES_JA));
      }
      throw new Error(formatMistaiError(undefined, MESSAGES_JA, "AI で作曲できませんでした。接続先・モデル・応答形式を確認してください。"));
    } finally {
      clearTimeout(timer);
      unsubscribeApproval?.();
      callerSignal?.removeEventListener("abort", abort);
      if (active === controller) active = undefined;
    }
  }

  async function composeViaChatCompletions(
    settings: AiSettings,
    model: string,
    prompt: string,
    signal: AbortSignal,
  ) {
    try {
      const { json: raw } = await compositionHttpJson(
        settings, "/chat/completions", "POST", compositionBody(model, prompt, settings), signal, fetchImpl,
      );
      return parseAiSongResponse(raw);
    } catch (error) {
      if (isRouteUnsupported(error)) throw new EndpointUnsupportedError();
      if (error instanceof CompositionRequestError && error.status === 502 && isLoopbackHttp(settings) && !/lyria/i.test(model)) {
        throw new EndpointUnsupportedError();
      }
      throw error;
    }
  }

  /** Whether consent and the destination still hold, regardless of the request having been aborted. */
  async function stillApproved(assertApproved: ApprovalCheck): Promise<boolean> {
    try { return await assertApproved.holds(); } catch { return false; }
  }

  async function composeHttpMusicJob(
    settings: AiSettings,
    model: string,
    prompt: string,
    signal: AbortSignal,
    assertApproved: ApprovalCheck,
  ) {
    const sendMusicJson = async (path: string, method: "GET" | "POST" | "DELETE", body: unknown, reqSignal: AbortSignal) =>
      compositionHttpJson(settings, path, method, body, reqSignal, fetchImpl);

    let jobResponse: { status: number; json: unknown };
    try {
      jobResponse = await sendMusicJson("/music", "POST", { model, prompt }, signal);
    } catch (error) {
      if (isRouteUnsupported(error)) throw new EndpointUnsupportedError();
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
    let cleanupNeeded = true;

    const fireBestEffortDelete = async () => {
      // Cancelling the job is still a transmission: skip it once consent or the destination has changed.
      if (!await stillApproved(assertApproved)) return;
      const deleteController = new AbortController();
      const deleteTimer = setTimeout(() => deleteController.abort(), DELETE_TIMEOUT_MS);
      try {
        await sendMusicJson(`/music/${jobId}`, "DELETE", undefined, deleteController.signal);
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
          const polled = await sendMusicJson(`/music/${jobId}`, "GET", undefined, signal);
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
      const audioBytes = await compositionHttpBytes(settings, `/music/${jobId}/content`, signal, fetchImpl);

      cleanupNeeded = false;
      return { bytes: audioBytes, mime: validateAiAudio(audioBytes) };
    } finally {
      if (cleanupNeeded) void fireBestEffortDelete();
    }
  }

  async function composeRoom(
    settings: AiSettings, model: string, prompt: string, signal: AbortSignal,
    assertApproved: ApprovalCheck,
    onProgress?: (progress: OaiMediaProgress) => void,
  ) {
    const scope = compositionRoomTransport();
    const client = deps.roomClient ?? scope;
    let job: JobHandle | undefined;
    let completed = false;
    try {
      networkDiagnostics.record("p2p", "info", () => ({ event: "request", room: "AI" }));
      const result = await client.requestMusic(settings.roomId, { model, prompt }, {
        signal, strictModel: true, maxBytes: MAX_AI_AUDIO_BYTES, timeoutMs: COMPOSITION_TIMEOUT_MS,
        onProgress(progress) {
          job = progress.job;
          onProgress?.(progress);
        },
      });
      job = result.job;
      signal.throwIfAborted();
      const mime = validateAiAudio(result.body);
      completed = true;
      return { bytes: result.body, mime };
    } finally {
      // Cancelling the job is still a transmission: skip it once consent or the destination has changed.
      if (job && !completed && await stillApproved(assertApproved)) {
        const cleanup = new AbortController();
        const timer = setTimeout(() => cleanup.abort(), DELETE_TIMEOUT_MS);
        try { await client.deleteJob(job, { signal: cleanup.signal }); }
        catch { /* Public API performs pinned, best-effort remote cancellation. */ }
        finally { clearTimeout(timer); }
      }
      scope.disconnect();
    }
  }

  async function listModelEntries(): Promise<MusicModelEntry[]> {
    return operation(async (settings, opSignal) => {
      if (settings.mode === "room") {
        const scope = compositionRoomTransport();
        try { return await scope.discover(settings.roomId, opSignal); }
        finally { scope.disconnect(); }
      }
      const { json } = await compositionHttpJson(settings, "/models", "GET", undefined, opSignal, fetchImpl);
      const raw = json as { data?: { id?: unknown; kind?: unknown; metered?: unknown }[] };
      if (!raw || !Array.isArray(raw.data)) throw new Error();
      const base = normalizeAiBaseUrl(settings.baseUrl);
      const kinds = new Map<string, AiModelInfo>();
      const entries = raw.data.slice(0, 2_000).flatMap(item => {
        if (typeof item?.id !== "string") return [];
        const kind = typeof item.kind === "string" && VALID_MODEL_KIND.test(item.kind) ? item.kind : undefined;
        const metered = item.metered === true ? true : undefined;
        if (kind || metered) kinds.set(item.id, { ...(kind ? { kind } : {}), ...(metered ? { metered } : {}) });
        return [{ id: item.id, ...(kind ? { kind } : {}), ...(metered ? { metered } : {}) }];
      });
      if (base) {
        if (!httpModelKinds.has(base) && httpModelKinds.size >= MAX_HTTP_KIND_CACHE_ORIGINS) {
          const oldest = httpModelKinds.keys().next().value;
          if (oldest !== undefined) httpModelKinds.delete(oldest);
        }
        httpModelKinds.set(base, kinds);
      }
      const music = new Set(filterMusicModels(entries));
      return entries.filter(entry => music.has(entry.id));
    });
  }

  return {
    start(model: string, prompt: string, signal?: AbortSignal, onProgress?: (progress: OaiMediaProgress) => void) {
      if (!model.trim() || model.length > 200 || /[\x00-\x1f\x7f]/.test(model)) return Promise.reject(new Error("作曲用モデルを選択してください。"));
      if (!prompt.trim() || prompt.length > 500) return Promise.reject(new Error("作曲用プロンプトは 1～500 文字で入力してください。"));
      const trimmedModel = model.trim();
      const trimmedPrompt = prompt.trim();
      return operation(async (settings, opSignal, assertApproved) => {
        if (settings.mode === "room") return composeRoom(settings, trimmedModel, trimmedPrompt, opSignal, assertApproved, onProgress);
        const base = normalizeAiBaseUrl(settings.baseUrl);
        const knownKind = base ? httpModelKinds.get(base)?.get(trimmedModel)?.kind : undefined;
        const isOpenRouter = settings.mode === "http" && new URL(settings.baseUrl).hostname === "openrouter.ai";
        const preferMusicJob = !isOpenRouter
          && (knownKind === "music" || (knownKind === undefined && isMusicJobModelName(trimmedModel)));
        if (preferMusicJob) {
          try {
            return await composeHttpMusicJob(settings, trimmedModel, trimmedPrompt, opSignal, assertApproved);
          } catch (error) {
            if (error instanceof EndpointUnsupportedError && !opSignal.aborted) {
              await assertApproved();
              return await composeViaChatCompletions(settings, trimmedModel, trimmedPrompt, opSignal);
            }
            throw error;
          }
        }
        try {
          return await composeViaChatCompletions(settings, trimmedModel, trimmedPrompt, opSignal);
        } catch (error) {
          if (error instanceof EndpointUnsupportedError && !opSignal.aborted && !isOpenRouter && !/lyria/i.test(trimmedModel)) {
            await assertApproved();
            return await composeHttpMusicJob(settings, trimmedModel, trimmedPrompt, opSignal, assertApproved);
          }
          throw error;
        }
      }, signal);
    },
    listModelEntries,
    cancel() { active?.abort(); },
    dispose() { active?.abort(); },
  };
}
