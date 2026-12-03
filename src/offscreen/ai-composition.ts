import type { AiModelInfo, AiSettings } from "../shared/ai-config";
import { normalizeAiBaseUrl } from "../shared/ai-config";
import { formatMistaiError, MESSAGES_JA, MistaiError, OAI_MEDIA_TIMEOUT_MS, OAI_MEDIA_POLL_INTERVAL_MS } from "@tik-choco/mistai";
import { aiHttpsPermission } from "../shared/ai-config";
import { aiTarget, hasAiConsent } from "../shared/ai-consent";
import type { AiConsent } from "../shared/ai-consent";
import { networkDiagnostics, sanitizeDiagnosticCode, type CompositionErrorKind } from "../shared/network-diagnostics";
import { AiConsentRequiredError, formatAiError, MistlOriginNotAllowedError } from "../shared/ai-errors";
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
  CHAT_COMPOSITION_TIMEOUT_MS,
  compositionHttpBytes,
  compositionHttpJson,
  CompositionRequestError,
  compositionRoomTransport,
  HELLO_REPLY_INTERVAL_MS,
} from "./ai-composition-transport";
import type { JobHandle, OaiMediaProgress, RoomConsumers } from "@tik-choco/mistai";
import type { MusicModelEntry } from "../shared/ai-song-response";

/** Throws when cancelled or no longer approved; `holds` checks consent and destination only, ignoring cancellation. */
type ApprovalCheck = (() => Promise<void>) & { holds: () => Promise<boolean> };

const DEFAULT_POLL_INTERVAL_MS = OAI_MEDIA_POLL_INTERVAL_MS;
const DELETE_TIMEOUT_MS = 5_000;
const MAX_HTTP_KIND_CACHE_ORIGINS = 16;
const PERMISSION_REQUIRED = "AI 接続先への権限を設定してください。";
const MUSIC_JOB_FAILED = "作曲ジョブが提供者側で失敗しました。モデルやプロンプトを確認してください。";
const AUDIO_VALIDATION_MESSAGES = new Set([
  "音声は 32 MiB 以下にしてください。",
  "音声の base64 データが壊れています。",
  "音声のストリームが途中で切れました。",
  "対応していない音声形式です。MP3・WAV・OGG・FLAC・M4A を使用してください。",
]);
const REQUEST_CODE_MESSAGES: Record<string, string> = {
  model_not_found: "選択したモデルが見つかりません。",
  model_not_allowed: "選択したモデルは許可されていません。",
  unsupported_service: "このサービスには対応していません。",
  unsupported_path: "この作曲 API には対応していません。",
  request_rejected: "作曲リクエストが拒否されました。",
  tools_unsupported: "ツールを使うリクエストには対応していません。",
  unauthorized: "認証を確認してください。",
  forbidden: "接続先へのアクセスが拒否されました。",
  invalid_request: "作曲リクエストの形式を確認してください。",
  invalid_value: "作曲リクエストの値を確認してください。",
  invalid_voice: "指定した音声を確認してください。",
  image_fetch_failed: "画像を取得できませんでした。",
  model_not_shared: "選択したモデルは共有されていません。",
  request_too_large: "作曲リクエストがサイズ制限を超えました。",
  scope_required: "必要なアクセス権がありません。",
  usage_limit_exceeded: "利用上限を超えました。",
  missing_required_parameter: "作曲リクエストに必要な項目がありません。",
  not_found: "作曲ジョブが見つかりません。",
  response_too_large: "作曲応答がサイズ制限を超えました。",
  other: "エラーコードを特定できませんでした。",
};

function compositionErrorKind(error: unknown, aborted: boolean, timedOut: boolean): CompositionErrorKind {
  if (aborted) return timedOut ? "timeout" : "aborted";
  if (error instanceof DOMException && error.name === "TimeoutError") return "timeout";
  if (error instanceof DOMException && error.name === "AbortError") return "aborted";
  if (error instanceof MistaiError && error.code === "REQUEST_TIMEOUT") return "timeout";
  if (error instanceof MistaiError) return "mistai";
  if (error instanceof CompositionRequestError) return "composition-request";
  if (error instanceof AiSongResponseError) return "response-format";
  if (error instanceof Error && AUDIO_VALIDATION_MESSAGES.has(error.message)) return "audio-validation";
  if (error instanceof TypeError) return "type-error";
  return "other";
}

function builtinErrorType(error: unknown): string | undefined {
  for (const constructor of [TypeError, RangeError, ReferenceError, SyntaxError, URIError, EvalError, AggregateError]) {
    if (error instanceof constructor) return constructor.name;
  }
  if (error instanceof DOMException && ["AbortError", "TimeoutError"].includes(error.name)) return error.name;
  if (error instanceof Error && error.constructor === Error) return "Error";
}

function compositionRequestMessage(error: CompositionRequestError): string {
  const status = typeof error.status === "number" && Number.isInteger(error.status) && error.status >= 100 && error.status <= 599
    ? ` (HTTP ${error.status})` : "";
  const code = sanitizeDiagnosticCode(error.code);
  const translation = error.code === undefined ? undefined : Object.hasOwn(MESSAGES_JA.errors, code)
    ? MESSAGES_JA.errors[code as keyof typeof MESSAGES_JA.errors] : REQUEST_CODE_MESSAGES[code];
  return `${error.message}${status}${translation ? ` ${translation}` : ""}`;
}

interface CompositionData { consent?: unknown; aiConsent?: AiConsent; settings: { ai: AiSettings }; aiRevision?: string }
interface CompositionApproval { target: string; revision?: string }
interface CompositionRoom extends CompositionApproval {
  consentAt?: number;
  transport: ReturnType<typeof compositionRoomTransport>;
  hasJob?: boolean;
}
interface CompositionDeps {
  getData(): CompositionData | Promise<CompositionData>;
  fetchImpl?: typeof fetch;
  roomClient?: Pick<RoomConsumers, "requestMusic" | "deleteJob">;
  ensureRoomNode?: (signal: AbortSignal) => Promise<unknown>;
  hasHostPermission?: (origin: string) => Promise<boolean>;
  pollIntervalMs?: number;
  subscribeApprovalChanges?: (listener: () => void) => () => void;
}

class EndpointUnsupportedError extends CompositionRequestError {
  constructor(error: CompositionRequestError) {
    super(error.message, { status: error.status, code: error.code });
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
  let activeApproval: CompositionApproval | undefined;
  let roomSession: CompositionRoom | undefined;
  let disposed = false;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const httpModelKinds = new Map<string, Map<string, AiModelInfo>>();
  const cancelled = () => new DOMException("作曲をキャンセルしました。", "AbortError");

  const matchesApproval = (data: CompositionData, approval: CompositionApproval) =>
    hasAiConsent(data, "composition") && aiTarget(data.settings.ai) === approval.target && data.aiRevision === approval.revision;
  const matchesRoom = (data: CompositionData, session: CompositionRoom) =>
    matchesApproval(data, session) && data.aiConsent?.at === session.consentAt;

  function releaseRoom(session = roomSession, force = false): void {
    if (!session) return;
    if (roomSession === session) roomSession = undefined;
    // Keep the pinned tunnel available until its in-flight job can be deleted.
    if (force || !session.hasJob) session.transport.disconnect();
  }

  async function revalidateApproval(): Promise<void> {
    const session = roomSession;
    const controller = active;
    const approval = activeApproval;
    if (!session && !approval) return;
    let latest: CompositionData | undefined;
    try { latest = await deps.getData(); } catch { /* Approval could not be confirmed. */ }
    const roomChanged = session !== undefined && roomSession === session && (!latest || !matchesRoom(latest, session));
    if (active === controller && (roomChanged || approval && (!latest || !matchesApproval(latest, approval)))) controller?.abort();
    if (roomChanged && roomSession === session) releaseRoom(session);
  }

  const unsubscribeApproval = deps.subscribeApprovalChanges?.(() => { void revalidateApproval(); });

  async function approved(): Promise<CompositionData> {
    const data = await deps.getData();
    if (roomSession && !matchesRoom(data, roomSession)) releaseRoom();
    if (!hasAiConsent(data, "composition")) throw new AiConsentRequiredError();
    const settings = data.settings.ai;
    const target = aiTarget(settings);
    const revision = data.aiRevision;
    if (settings.mode === "http") {
      const permission = aiHttpsPermission(settings.baseUrl);
      const allowed = deps.hasHostPermission ?? (origin => chrome.permissions.contains({ origins: [origin] }));
      if (permission && !await allowed(permission)) throw new Error(PERMISSION_REQUIRED);
    }
    const latest = await deps.getData();
    if (!hasAiConsent(latest, "composition") || aiTarget(latest.settings.ai) !== target
      || latest.aiRevision !== revision) throw cancelled();
    return latest;
  }

  async function operation<T>(
    task: (settings: AiSettings, signal: AbortSignal, assertApproved: ApprovalCheck, setDeadline: (timeoutMs: number) => void,
      session?: CompositionRoom) => Promise<T>,
    callerSignal?: AbortSignal,
    useDefaultDeadline = true,
  ): Promise<T> {
    if (disposed) throw cancelled();
    if (active) throw new Error("作曲またはモデル一覧の取得が進行中です。");
    const controller = new AbortController();
    let session: CompositionRoom | undefined;
    active = controller;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timeoutMessage = "作曲が 5 分でタイムアウトしました。";
    const setDeadline = (timeoutMs: number) => {
      clearTimeout(timer);
      timeoutMessage = timeoutMs === OAI_MEDIA_TIMEOUT_MS
        ? "作曲が 3 時間でタイムアウトしました。" : "作曲が 5 分でタイムアウトしました。";
      timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    };
    if (useDefaultDeadline) setDeadline(CHAT_COMPOSITION_TIMEOUT_MS);
    const interrupted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener("abort", () => {
        releaseRoom(session);
        reject(timedOut ? new Error(timeoutMessage) : cancelled());
      }, { once: true });
    });
    const abort = () => controller.abort();
    callerSignal?.addEventListener("abort", abort, { once: true });
    if (callerSignal?.aborted) abort();
    try {
      return await Promise.race([interrupted, (async () => {
        const data = await approved();
        controller.signal.throwIfAborted();
        const approval = { target: aiTarget(data.settings.ai), revision: data.aiRevision };
        activeApproval = approval;
        const holds = async () => matchesApproval(await deps.getData(), approval);
        const assertApproved: ApprovalCheck = Object.assign(async () => {
          controller.signal.throwIfAborted();
          const ok = await holds().catch(() => false);
          controller.signal.throwIfAborted();
          if (!ok) {
            releaseRoom(session);
            throw cancelled();
          }
        }, { holds });
        if (data.settings.ai.mode === "room" && deps.ensureRoomNode) {
          await deps.ensureRoomNode(controller.signal);
          await assertApproved();
        }
        await assertApproved();
        if (data.settings.ai.mode === "room") {
          if (roomSession && !matchesRoom(data, roomSession)) releaseRoom();
          session = roomSession ??= { ...approval, consentAt: data.aiConsent?.at, transport: compositionRoomTransport(data.settings.ai.roomId) };
        }
        const result = await task(data.settings.ai, controller.signal, assertApproved, setDeadline, session);
        await assertApproved();
        return result;
      })()]);
    } catch (error) {
      const errorKind = compositionErrorKind(error, controller.signal.aborted, timedOut);
      if (!useDefaultDeadline) {
        const code = error instanceof MistaiError || error instanceof CompositionRequestError ? error.code : undefined;
        const status = error instanceof MistaiError ? error.details?.status
          : error instanceof CompositionRequestError ? error.status : undefined;
        networkDiagnostics.record("ai", "error", () => ({ event: "composition-error", code, errorKind, errorType: builtinErrorType(error),
          ...(controller.signal.aborted ? { reason: timedOut ? "timeout" : "aborted" } : {}),
          ...(typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? { statusCode: status } : {}),
        }));
      }
      if (error instanceof AiSongResponseError) throw error;
      if (controller.signal.aborted) throw timedOut ? new MistaiError("REQUEST_TIMEOUT", timeoutMessage) : cancelled();
      if (error instanceof MistlOriginNotAllowedError || error instanceof AiConsentRequiredError) throw error;
      if (error instanceof CompositionRequestError) throw new Error(compositionRequestMessage(error));
      if (error instanceof MistaiError) {
        if (error.code === "REQUEST_TOO_LARGE") throw new Error("音声は 32 MiB 以下にしてください。");
        throw new MistaiError(error.code, formatAiError(error, "AI の作曲応答を取得できませんでした。"));
      }
      if (errorKind === "timeout") throw new MistaiError("REQUEST_TIMEOUT", "作曲がタイムアウトしました。");
      if (errorKind === "aborted") throw cancelled();
      if (error instanceof Error && (errorKind === "audio-validation"
        || [PERMISSION_REQUIRED, MUSIC_JOB_FAILED].includes(error.message))) {
        throw new Error(error.message);
      }
      throw new Error("AI で作曲できませんでした。接続先・モデル・応答形式を確認してください。(詳細は開発者モードのネットワークログ)");
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", abort);
      if (active === controller) { active = undefined; activeApproval = undefined; }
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
      if (error instanceof CompositionRequestError && isRouteUnsupported(error)) throw new EndpointUnsupportedError(error);
      if (error instanceof CompositionRequestError && error.status === 502 && isLoopbackHttp(settings) && !/lyria/i.test(model)) {
        throw new EndpointUnsupportedError(error);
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
      if (error instanceof CompositionRequestError && isRouteUnsupported(error)) throw new EndpointUnsupportedError(error);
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
          throw new Error(MUSIC_JOB_FAILED);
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
    assertApproved: ApprovalCheck, session: CompositionRoom,
    onProgress?: (progress: OaiMediaProgress) => void,
  ) {
    const scope = session.transport;
    const client = deps.roomClient ?? scope;
    let job: JobHandle | undefined;
    let progressSeen = false;
    let completed = false;
    let stage: OaiMediaProgress["stage"] | undefined;
    const request = async () => {
      networkDiagnostics.record("p2p", "info", () => ({ event: "request", room: "AI" }));
      return client.requestMusic(settings.roomId, { model, prompt }, {
        signal, strictModel: true, maxBytes: MAX_AI_AUDIO_BYTES,
        onProgress(progress) {
          progressSeen = true;
          job = progress.job;
          session.hasJob = true;
          if (progress.stage !== stage) {
            stage = progress.stage;
            networkDiagnostics.record("ai", "info", () => ({ event: "composition-progress", stage: progress.stage,
              ...(typeof progress.progress === "number" && Number.isFinite(progress.progress)
                && progress.progress >= 0 && progress.progress <= 1 ? { progress: progress.progress } : {}),
              bytes: progress.bytesReceived, peerId: progress.job.providerId,
            }));
          }
          onProgress?.(progress);
        },
      });
    };
    try {
      const firstRequestAt = Date.now();
      const result = await request().catch(async error => {
        // mistai OaiTunnelClient.requestMedia calls report("polling") immediately after
        // createMediaJob returns a valid job handle, before polling or downloading.
        // Its public onProgress callback therefore rules out retrying an existing job,
        // including a pinned-provider PROVIDER_NOT_FOUND failure later in that job.
        if (progressSeen || signal.aborted
          || !(error instanceof MistaiError) || error.code !== "PROVIDER_NOT_FOUND") throw error;
        // Public APIs expose no hello timestamp. The session sent its hello no later than
        // the first request started, so waiting until then + the reply interval guarantees
        // mistl will answer again without observing protocol messages. Rejoining sends a new hello.
        scope.disconnect();
        const retryAt = firstRequestAt + HELLO_REPLY_INTERVAL_MS;
        await sleepAbortable(Math.max(0, retryAt - Date.now()), signal);
        await assertApproved();
        return request();
      });
      job = result.job;
      session.hasJob = true;
      signal.throwIfAborted();
      const mime = validateAiAudio(result.body);
      completed = true;
      return { bytes: result.body, mime };
    } finally {
      // Cancelling the job is still a transmission: skip it once consent or the destination has changed.
      if (job && !completed && await stillApproved(assertApproved) && !disposed) {
        const cleanup = new AbortController();
        const timer = setTimeout(() => cleanup.abort(), DELETE_TIMEOUT_MS);
        try { await client.deleteJob(job, { signal: cleanup.signal }); }
        catch { /* Public API performs pinned, best-effort remote cancellation. */ }
        finally { clearTimeout(timer); }
      }
      session.hasJob = false;
      if (signal.aborted || roomSession !== session) scope.disconnect();
    }
  }

  async function listModelEntries(): Promise<MusicModelEntry[]> {
    return operation(async (settings, opSignal, _assertApproved, _setDeadline, session) => {
      if (session) return session.transport.discover(opSignal);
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
      return operation(async (settings, opSignal, assertApproved, setDeadline, session) => {
        if (session) {
          setDeadline(OAI_MEDIA_TIMEOUT_MS);
          return composeRoom(settings, trimmedModel, trimmedPrompt, opSignal, assertApproved, session, onProgress);
        }
        // HTTP media jobs share mistai's full job deadline. Chat audio retains the existing request deadline.
        const musicJob = () => {
          setDeadline(OAI_MEDIA_TIMEOUT_MS);
          return composeHttpMusicJob(settings, trimmedModel, trimmedPrompt, opSignal, assertApproved);
        };
        const chat = () => {
          setDeadline(CHAT_COMPOSITION_TIMEOUT_MS);
          return composeViaChatCompletions(settings, trimmedModel, trimmedPrompt, opSignal);
        };
        const base = normalizeAiBaseUrl(settings.baseUrl);
        const knownKind = base ? httpModelKinds.get(base)?.get(trimmedModel)?.kind : undefined;
        const isOpenRouter = settings.mode === "http" && new URL(settings.baseUrl).hostname === "openrouter.ai";
        const preferMusicJob = !isOpenRouter
          && (knownKind === "music" || (knownKind === undefined && isMusicJobModelName(trimmedModel)));
        if (preferMusicJob) {
          try {
            return await musicJob();
          } catch (error) {
            if (error instanceof EndpointUnsupportedError && !opSignal.aborted) {
              await assertApproved();
              return await chat();
            }
            throw error;
          }
        }
        try {
          return await chat();
        } catch (error) {
          if (error instanceof EndpointUnsupportedError && !opSignal.aborted && !isOpenRouter && !/lyria/i.test(trimmedModel)) {
            await assertApproved();
            return await musicJob();
          }
          throw error;
        }
      }, signal, false);
    },
    listModelEntries,
    cancel() { active?.abort(); if (!active) releaseRoom(); },
    dispose() {
      disposed = true;
      unsubscribeApproval?.();
      releaseRoom(roomSession, true);
      active?.abort();
    },
  };
}
