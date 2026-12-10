import type { Track } from "../core/types";
import type { AiMessage } from "../shared/ai-config";
import { resolveAiTarget } from "../shared/ai-config";
import { aiTarget, hasAiConsent } from "../shared/ai-consent";
import { isAiSongTrack } from "../shared/ai-songs";
import { AppError } from "../shared/app-error";
import { localizedLanguage } from "../shared/localized-message";
import {
  buildLyricsTranslationPrompt, lyricsReadingKind, lyricsTranslationLines, mapLyricsTranslation, parseLyricsTranslationResponse,
} from "../shared/lyrics-translation";
import type { LyricsTranslationLanguage, LyricsTranslationLine } from "../shared/lyrics-translation";
import { lyricsTranslationCacheKey } from "../shared/lyrics-translation-cache";
import { LYRICS_TRANSLATION_PORT_PREFIX } from "../shared/lyrics-types";
import type {
  LyricsData, LyricsTranslationRequest, LyricsTranslationResult, LyricsTranslationState,
} from "../shared/lyrics-types";
import type { LocalData } from "../shared/storage";
import { TEXT_PLAYLIST_TIMEOUT_MS } from "./text-playlists";

/** The same limit as text-to-playlist: room and HTTP timeouts plus queueing behind another AI request. */
export const LYRICS_TRANSLATION_TIMEOUT_MS = TEXT_PLAYLIST_TIMEOUT_MS;

/** The track playing now. `lyrics` comes from the background's own lookup, never from a page. */
export interface LyricsTranslationCurrent { track?: Track; preview: boolean; lyrics?: LyricsData }

interface LyricsTranslationDeps {
  getData(): LocalData;
  current(): Promise<LyricsTranslationCurrent>;
  /** Whether this track is still the one playing. */
  isCurrent(trackId: string): boolean;
  requestAi(messages: AiMessage[], parse: (content: string) => LyricsTranslationLine[] | undefined, signal: AbortSignal,
    confirmed: { consentTarget: string; aiRevision: string }): Promise<LyricsTranslationLine[]>;
  cache: { get(key: string): Promise<LyricsTranslationLine[] | undefined>; put(key: string, lines: readonly LyricsTranslationLine[]): Promise<void> };
  language?: () => LyricsTranslationLanguage;
  timeoutMs?: number;
}

function validRequestId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9-]{1,64}$/.test(value);
}

function validText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

export function createLyricsTranslationManager(deps: LyricsTranslationDeps) {
  const { getData, requestAi, cache } = deps;
  const language = deps.language ?? localizedLanguage;
  let active: { requestId: string; controller: AbortController } | undefined;
  /** Cancels that arrived before their request (the port and the message travel separately). */
  const cancelled = new Set<string>();

  /** Whether the switch is still on and the destination is still the approved one the listener confirmed. */
  function stillAllowed(consentTarget: string, aiRevision: string): boolean {
    const data = getData();
    const target = resolveAiTarget(data.settings, "lyrics");
    return data.settings.lyricsTranslationEnabled === true && !!target && hasAiConsent(data, "lyrics")
      && aiTarget(target) === consentTarget && data.settings.ai.updatedAt === aiRevision;
  }

  /** Everything needed to show, confirm or send, or undefined when the feature cannot be used for this track. */
  async function prepare() {
    const current = await deps.current();
    const { track, lyrics } = current;
    if (!track || current.preview || isAiSongTrack(track) || !lyrics) return;
    const data = getData();
    if (data.settings.lyricsTranslationEnabled !== true) return;
    const target = resolveAiTarget(data.settings, "lyrics");
    if (!target || !hasAiConsent(data, "lyrics")) return;
    const extraction = lyricsTranslationLines(lyrics);
    if (!extraction.lines.length) return;
    const reading = lyricsReadingKind(extraction.lines);
    const uiLanguage = language();
    const key = await lyricsTranslationCacheKey(extraction.lines, uiLanguage, reading);
    if (!deps.isCurrent(track.id)) return;
    return { track, target, aiRevision: data.settings.ai.updatedAt, extraction, reading, uiLanguage, key };
  }

  async function state(): Promise<LyricsTranslationState> {
    const plan = await prepare();
    if (!plan) return { available: false };
    const { track, target, extraction, key } = plan;
    const base = { available: true as const, trackId: track.id, key, count: extraction.numbers.length };
    // A cached result is shown without any network request.
    const cached = await cache.get(key);
    if (cached) return { ...base, lines: mapLyricsTranslation(extraction, cached) };
    return { ...base, confirm: {
      mode: target.mode, destination: target.mode === "room" ? target.roomId : target.baseUrl, model: target.model,
      apiKey: target.mode === "http" && !!target.apiKey, consentTarget: aiTarget(target), aiRevision: plan.aiRevision,
      lines: extraction.lines.length, characters: extraction.lines.reduce((sum, line) => sum + Array.from(line).length, 0),
      ...plan.reading ? { reading: plan.reading } : {},
    } };
  }

  async function start(request: Extract<LyricsTranslationRequest, { type: "lyrics-translation-start" }>): Promise<LyricsTranslationResult> {
    if (!validRequestId(request.requestId) || !validText(request.key, 128) || !validText(request.consentTarget, 4096)
      || typeof request.aiRevision !== "string" || request.aiRevision.length > 64) throw new AppError("errLyricsTranslationInvalidRequest");
    if (cancelled.delete(request.requestId)) throw new AppError("errLyricsTranslationCanceled");
    // One request at a time; a second one is refused rather than queued.
    if (active) throw new AppError("errLyricsTranslationBusy");
    const controller = new AbortController();
    active = { requestId: request.requestId, controller };
    try {
      const plan = await prepare();
      if (controller.signal.aborted) throw new AppError("errLyricsTranslationCanceled");
      if (!plan) throw new AppError("errLyricsTranslationUnavailable");
      // The lyrics must be the ones the confirmation screen counted.
      if (plan.key !== request.key) throw new AppError("errLyricsTranslationLyricsChanged");
      if (request.consentTarget !== aiTarget(plan.target) || request.aiRevision !== plan.aiRevision) {
        throw new AppError("aiSongsTheEndpointChangedDuringConfirmationPleaseTryAgain");
      }
      const result = (lines: LyricsTranslationLine[]): LyricsTranslationResult => {
        // A result for the previous track is never shown on the next one.
        if (!deps.isCurrent(plan.track.id)) throw new AppError("errLyricsTranslationLyricsChanged");
        return { ok: true, requestId: request.requestId, trackId: plan.track.id, key: plan.key,
          count: plan.extraction.numbers.length, lines: mapLyricsTranslation(plan.extraction, lines) };
      };
      const cached = await cache.get(plan.key);
      if (cached) return result(cached);
      const prompt = buildLyricsTranslationPrompt(plan.extraction.lines, plan.uiLanguage, plan.reading);
      if (!prompt) throw new AppError("errLyricsTranslationUnavailable");
      const timeout = AbortSignal.timeout(deps.timeoutMs ?? LYRICS_TRANSLATION_TIMEOUT_MS);
      const signal = AbortSignal.any([controller.signal, timeout]);
      // Settle promptly on cancel or timeout even while the request waits in the AI queue.
      const stopped = new Promise<never>((_, reject) => {
        const stop = () => reject(new AppError(timeout.aborted && !controller.signal.aborted ? "errLyricsTranslationTimedOut" : "errLyricsTranslationCanceled"));
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
      });
      stopped.catch(() => {});
      let lines: LyricsTranslationLine[];
      try {
        lines = await Promise.race([
          requestAi([{ role: "system", content: prompt.system }, { role: "user", content: prompt.user }],
            content => parseLyricsTranslationResponse(content, plan.extraction.lines), signal,
            { consentTarget: request.consentTarget, aiRevision: request.aiRevision }),
          stopped,
        ]);
      } catch (error) {
        if (timeout.aborted && !controller.signal.aborted) throw new AppError("errLyricsTranslationTimedOut");
        if (controller.signal.aborted) throw new AppError("errLyricsTranslationCanceled");
        throw error;
      }
      if (controller.signal.aborted) throw new AppError("errLyricsTranslationCanceled");
      // Turning the feature off or withdrawing AI approval during the send discards the reply.
      if (!stillAllowed(request.consentTarget, request.aiRevision)) throw new AppError("errLyricsTranslationUnavailable");
      // Only a successful reply is cached; failures throw above and leave nothing behind.
      await cache.put(plan.key, lines);
      if (controller.signal.aborted) throw new AppError("errLyricsTranslationCanceled");
      if (!stillAllowed(request.consentTarget, request.aiRevision)) throw new AppError("errLyricsTranslationUnavailable");
      return result(lines);
    } finally {
      if (active?.controller === controller) active = undefined;
    }
  }

  function cancel(request: { requestId: unknown }): { ok: true } {
    if (!validRequestId(request.requestId)) return { ok: true };
    if (active && active.requestId === request.requestId) active.controller.abort();
    else {
      cancelled.add(request.requestId);
      // Request IDs are random, so a short memory is enough.
      if (cancelled.size > 32) cancelled.delete(cancelled.values().next().value!);
    }
    return { ok: true };
  }

  /** Stops a running request, for example when the data is erased or AI approval is withdrawn. */
  function stop() { active?.controller.abort(); }

  /**
   * Ties a running request to the page that asked for it. Closing or reloading the page drops the port, which
   * cancels the request. The caller checks that the port comes from the dashboard or the side panel.
   */
  function watchPort(port: chrome.runtime.Port): boolean {
    if (!port.name.startsWith(LYRICS_TRANSLATION_PORT_PREFIX)) return false;
    const requestId = port.name.slice(LYRICS_TRANSLATION_PORT_PREFIX.length);
    if (!validRequestId(requestId)) { port.disconnect(); return true; }
    port.onDisconnect.addListener(() => { cancel({ requestId }); });
    return true;
  }

  async function handle(request: LyricsTranslationRequest): Promise<LyricsTranslationState | LyricsTranslationResult | { ok: true }> {
    switch (request.type) {
      case "lyrics-translation-state": return state();
      case "lyrics-translation-start": return start(request);
      case "lyrics-translation-cancel": return cancel(request);
      default: throw new AppError("errLyricsTranslationInvalidRequest");
    }
  }

  return { handle, watchPort, stop, isActive: () => active !== undefined };
}
