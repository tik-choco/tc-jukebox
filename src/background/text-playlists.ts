import type { Track } from "../core/types";
import type { AiMessage } from "../shared/ai-config";
import { resolveAiTarget } from "../shared/ai-config";
import { aiTarget, hasAiConsent } from "../shared/ai-consent";
import { AppError } from "../shared/app-error";
import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
import type {
  PlaylistMutationResult, PlaylistRequest, TextPlaylistProposalResult, TextPlaylistRequest, TextPlaylistSaveResult,
} from "../shared/messages";
import { playlistTrackSnapshot } from "../shared/playlist-track";
import type { LocalData } from "../shared/storage";
import {
  buildTextPlaylistPrompt, cleanTextPlaylistInput, parseTextPlaylistResponse, revalidateTextPlaylistEntries,
  selectTextPlaylistCandidates, textPlaylistEntries, TEXT_PLAYLIST_INPUT_MAX, TEXT_PLAYLIST_MAX_COUNT,
} from "../shared/text-playlist";
import type { TextPlaylistAiResponse } from "../shared/text-playlist";
import { playlistText } from "./playlist-validation";
import { TEXT_PLAYLIST_PORT_PREFIX } from "../shared/text-playlist";

/** Covers the room and HTTP request timeouts plus queueing behind another AI request. */
export const TEXT_PLAYLIST_TIMEOUT_MS = 150_000;

const LANGUAGE_NAMES = { ja: "Japanese (ja)", en: "English (en)", "zh-CN": "Simplified Chinese (zh-CN)" } as const;

interface TextPlaylistDeps {
  run<T>(task: () => Promise<T>): Promise<T>;
  getData(): LocalData;
  requestAi(messages: AiMessage[], parse: (content: string) => TextPlaylistAiResponse | undefined, signal: AbortSignal,
    confirmed: { consentTarget: string; aiRevision: string }): Promise<TextPlaylistAiResponse>;
  createPlaylist(request: () => PlaylistRequest): Promise<PlaylistMutationResult>;
  timeoutMs?: number;
}

function validRequestId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9-]{1,64}$/.test(value);
}

function validCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= TEXT_PLAYLIST_MAX_COUNT;
}

function proposalTrack(value: unknown): Track {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  if (!raw || typeof raw.id !== "string" || typeof raw.title !== "string" || typeof raw.artist !== "string"
    || !Array.isArray(raw.tags) || raw.tags.some(tag => typeof tag !== "string")) throw new AppError("playlistValidationInvalidTrackDetails");
  return raw as unknown as Track;
}

export function createTextPlaylistManager(deps: TextPlaylistDeps) {
  const { run, getData, requestAi, createPlaylist } = deps;
  let active: { requestId: string; controller: AbortController } | undefined;
  /** Cancels that arrived before their request (the port and the message travel separately). */
  const cancelled = new Set<string>();

  async function generate(request: Extract<TextPlaylistRequest, { type: "text-playlist-generate" }>): Promise<TextPlaylistProposalResult> {
    if (!validRequestId(request.requestId) || !validCount(request.count) || typeof request.input !== "string") {
      throw new AppError("errTextPlaylistInvalidRequest");
    }
    if (Array.from(request.input).length > TEXT_PLAYLIST_INPUT_MAX) throw new AppError("errTextPlaylistInvalidRequest");
    const input = cleanTextPlaylistInput(request.input);
    if (!input) throw new AppError("errTextPlaylistEmptyInput");
    // A second request while one is running is refused rather than queued.
    if (cancelled.delete(request.requestId)) throw new AppError("errTextPlaylistCanceled");
    if (active) throw new AppError("errTextPlaylistBusy");
    const controller = new AbortController();
    active = { requestId: request.requestId, controller };
    try {
      const plan = await run(async () => {
        const data = getData();
        const target = resolveAiTarget(data.settings, "playlist");
        if (!target || !hasAiConsent(data, "playlist")) throw new AppError("errTextPlaylistConsentRequired");
        if (request.consentTarget !== aiTarget(target) || request.aiRevision !== data.settings.ai.updatedAt) {
          throw new AppError("aiSongsTheEndpointChangedDuringConfirmationPleaseTryAgain");
        }
        const set = selectTextPlaylistCandidates(data.library, input, target.mode, data.aiSongs);
        if (!set.sentCount) throw new AppError("errTextPlaylistNoCandidates");
        // What is sent must match what the confirmation screen showed.
        if (set.libraryCount !== request.libraryCount || set.sentCount !== request.sentCount) throw new AppError("errTextPlaylistLibraryChanged");
        const prompt = buildTextPlaylistPrompt(input, set.candidates, request.count, LANGUAGE_NAMES[localizedLanguage()]);
        if (!prompt) throw new AppError("errTextPlaylistPromptTooLarge");
        return { candidates: set.candidates, prompt };
      });
      const timeout = AbortSignal.timeout(deps.timeoutMs ?? TEXT_PLAYLIST_TIMEOUT_MS);
      const signal = AbortSignal.any([controller.signal, timeout]);
      // Settle promptly on cancel or timeout even while the request waits in the AI queue.
      const stopped = new Promise<never>((_, reject) => {
        const stop = () => reject(new AppError(timeout.aborted && !controller.signal.aborted ? "errTextPlaylistTimedOut" : "errTextPlaylistCanceled"));
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
      });
      let reply: TextPlaylistAiResponse;
      try {
        reply = await Promise.race([
          requestAi([{ role: "user", content: plan.prompt }], content => parseTextPlaylistResponse(content, plan.candidates, request.count), signal,
            { consentTarget: request.consentTarget, aiRevision: request.aiRevision }),
          stopped,
        ]);
      } catch (error) {
        if (timeout.aborted && !controller.signal.aborted) throw new AppError("errTextPlaylistTimedOut");
        if (controller.signal.aborted) throw new AppError("errTextPlaylistCanceled");
        throw error;
      }
      if (controller.signal.aborted) throw new AppError("errTextPlaylistCanceled");
      const tracks = textPlaylistEntries(reply.order, plan.candidates).map(entry => entry.track);
      if (!tracks.length) throw new AppError("errTextPlaylistResponseInvalid");
      return { ok: true, requestId: request.requestId, title: reply.title, description: reply.description, tracks };
    } finally {
      if (active?.controller === controller) active = undefined;
    }
  }

  function cancel(request: Extract<TextPlaylistRequest, { type: "text-playlist-cancel" }>): { ok: true } {
    if (!validRequestId(request.requestId)) return { ok: true };
    if (active && active.requestId === request.requestId) active.controller.abort();
    else {
      cancelled.add(request.requestId);
      // Request IDs are random, so a short memory is enough.
      if (cancelled.size > 32) cancelled.delete(cancelled.values().next().value!);
    }
    return { ok: true };
  }

  /**
   * Ties a running request to the dashboard that asked for it. Closing or reloading the tab drops the port,
   * which cancels the request. The caller checks that the port comes from the dashboard.
   */
  function watchPort(port: chrome.runtime.Port): boolean {
    if (!port.name.startsWith(TEXT_PLAYLIST_PORT_PREFIX)) return false;
    const requestId = port.name.slice(TEXT_PLAYLIST_PORT_PREFIX.length);
    if (!validRequestId(requestId)) { port.disconnect(); return true; }
    port.onDisconnect.addListener(() => { cancel({ type: "text-playlist-cancel", requestId }); });
    return true;
  }

  async function save(request: Extract<TextPlaylistRequest, { type: "text-playlist-save" }>): Promise<TextPlaylistSaveResult> {
    if (!Array.isArray(request.tracks) || request.tracks.length > TEXT_PLAYLIST_MAX_COUNT) throw new AppError("errTextPlaylistInvalidRequest");
    const proposal = request.tracks.map(track => ({ track: proposalTrack(track) }));
    const name = playlistText(request.name, 80) || t("textPlaylistDefaultName");
    const description = playlistText(request.description, 300);
    let dropped = 0;
    // Checked inside the playlist lock, against the library at the moment of saving.
    const result = await createPlaylist(() => {
      const data = getData();
      const kept = revalidateTextPlaylistEntries(proposal, data.library, data.aiSongs);
      if (!kept.length) throw new AppError("errTextPlaylistNoTracks");
      dropped = proposal.length - kept.length;
      return { type: "playlist-create", name, ...(description ? { description } : {}), tracks: kept.map(entry => playlistTrackSnapshot(entry.track)) };
    });
    return { ok: true, id: result.id, dropped };
  }

  async function handle(request: TextPlaylistRequest): Promise<TextPlaylistProposalResult | TextPlaylistSaveResult | { ok: true }> {
    switch (request.type) {
      case "text-playlist-generate": return generate(request);
      case "text-playlist-cancel": return cancel(request);
      case "text-playlist-save": return save(request);
      default: throw new AppError("errTextPlaylistInvalidRequest");
    }
  }

  return { handle, watchPort, isActive: () => active !== undefined };
}
