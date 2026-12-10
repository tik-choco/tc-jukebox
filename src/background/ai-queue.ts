import type { LibraryEntry } from "../core/types";
import { aiTarget, hasAiConsent } from "../shared/ai-consent";
import { aiHttpsPermission, resolveAiTarget } from "../shared/ai-config";
import type { AiCachedTags, AiEnrichment, AiMessage, AiNameProposal, AiTarget, AiTaskId } from "../shared/ai-config";
import { MistaiError } from "@tik-choco/mistai";
import { aiErrorFromCode, formatAiError, redactMistaiError } from "../shared/ai-errors";
import { AppError } from "../shared/app-error";
import { isMessageKey, type MessageKey } from "../shared/localized-message";
import { requestAiHttp } from "../shared/ai-http";
import {
  aiBatches, aiCacheKey, buildTaggingMessages, canSendTrackToAi, InvalidAiResponseError, needsAiTagging, parseTaggingResponse, reserveAiRequest,
  resolveAiTags, buildNameMessages, AI_BATCH_SIZE, AI_RESPONSE_LIMIT,
} from "../shared/ai-tagging";
import type { AiTagResult } from "../shared/ai-tagging";
import type { AiRoomCancel, AiRoomReply, AiRoomRequest } from "../shared/messages";
import { metadataRetry } from "../shared/metadata";
import type { MetadataDeps } from "../shared/metadata";
import type { LocalData } from "../shared/storage";
import { verifyAiName } from "./ai-name";
import { isAiSongTrack } from "../shared/ai-songs";

const nameLookupError = "errAiItunesNameFailed";

interface ConfirmedRequestCodes { consent: MessageKey; canceled: MessageKey; unavailable: MessageKey; tooLong: MessageKey; invalid: MessageKey }
const PLAYLIST_CODES: ConfirmedRequestCodes = { consent: "errTextPlaylistConsentRequired", canceled: "errTextPlaylistCanceled",
  unavailable: "errTextPlaylistUnavailable", tooLong: "errTextPlaylistResponseTooLong", invalid: "errTextPlaylistResponseInvalid" };
const LYRICS_CODES: ConfirmedRequestCodes = { consent: "errLyricsTranslationConsentRequired", canceled: "errLyricsTranslationCanceled",
  unavailable: "errLyricsTranslationUnavailable", tooLong: "errLyricsTranslationResponseTooLong", invalid: "errLyricsTranslationResponseInvalid" };

function aiFailureStatus(error: unknown, fallbackCode: MessageKey) {
  if (error instanceof AppError && !(error instanceof InvalidAiResponseError)) {
    return { lastFailureAt: Date.now(), error: error.code, errorCode: undefined };
  }
  const safe = error instanceof InvalidAiResponseError ? error : redactMistaiError(error);
  return {
    lastFailureAt: Date.now(),
    error: safe instanceof InvalidAiResponseError || !safe ? fallbackCode : formatAiError(safe),
    errorCode: safe instanceof InvalidAiResponseError ? undefined : safe?.code,
  };
}

type TaggingBatchResult = { proceed: boolean; failure?: ReturnType<typeof aiFailureStatus> };

interface QueueDeps {
  run<T>(task: () => Promise<T>): Promise<T>;
  getData(): LocalData;
  getGeneration(): number;
  save(patch: Partial<LocalData>): Promise<void>;
  findCurrent(entry: LibraryEntry): LibraryEntry | undefined;
  apply(entry: LibraryEntry, result: AiEnrichment): Promise<void>;
  metadataAllowed(entry: LibraryEntry): boolean;
  /** True when the free info check (iTunes / MusicBrainz) ran but could not complete. */
  metadataCheckFailed?(entry: LibraryEntry): boolean;
  getMetadataDeps(signal: AbortSignal, isCurrent: () => boolean): MetadataDeps;
}

export async function requireAiHost(baseUrl: string): Promise<void> {
  const origin = aiHttpsPermission(baseUrl);
  if (origin && !await chrome.permissions.contains({ origins: [origin] })) {
    throw new AppError("errAiHostPermissionRequired");
  }
}

export function createAiQueue(deps: QueueDeps) {
  let requested = false;
  let manualRequested = false;
  let active: AbortController | undefined;
  let mixRequests = new AbortController();
  let pending = Promise.resolve();
  const data = deps.getData;
  const taggingEnabled = () => data().settings.aiTaggingEnabled
    && (hasAiConsent(data(), "tagging") || hasAiConsent(data(), "name"));

  function currentTarget(target: AiTarget, task: AiTaskId): boolean {
    const latest = resolveAiTarget(data().settings, task);
    return !!latest && hasAiConsent(data(), task) && JSON.stringify(latest) === JSON.stringify(target);
  }

  function combinedNames(target: AiTarget): boolean {
    const name = resolveAiTarget(data().settings, "name");
    return !!name && hasAiConsent(data(), "name") && aiTarget(name) === aiTarget(target)
      && name.apiKey === target.apiKey
      && (name.reasoningEffort ?? "none") === (target.reasoningEffort ?? "none");
  }

  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = pending.then(task);
    pending = next.then(() => {}, () => {});
    return next;
  }

  async function request(settings: AiTarget, task: AiTaskId, messages: AiMessage[], signal: AbortSignal, isCurrent: () => boolean) {
    const plan = await deps.run(async () => {
      if (!isCurrent() || !currentTarget(settings, task)) return;
      const { aiStatus, nodeId, aiRequestTimes } = data();
      const roomStatus = aiStatus?.rooms ? aiStatus.rooms[settings.roomId] : aiStatus;
      if (settings.mode === "room" && (!nodeId || roomStatus?.roomStatus !== "online" || !roomStatus.providers.length)) return;
      const now = Date.now();
      const reserved = reserveAiRequest(aiRequestTimes ?? [], now);
      if (!reserved) {
        await deps.save({ aiStatus: { ...aiStatus, providers: aiStatus?.providers ?? [], running: false,
          lastFailureAt: now, error: "errAiHourlyLimit", errorCode: undefined } });
        return;
      }
      await deps.save({ aiRequestTimes: reserved, aiStatus: { ...aiStatus,
        providers: aiStatus?.providers ?? [], running: true, error: undefined, errorCode: undefined } });
      return { nodeId };
    });
    if (!plan || !isCurrent() || !currentTarget(settings, task)) return;
    // Keep the worker alive during the existing HTTP and room request timeouts.
    const heartbeat = setInterval(() => {
      void chrome.storage.local.get("aiRequestTimes").catch(() => {});
    }, 20_000);
    try {
      if (settings.mode === "http") {
        await requireAiHost(settings.baseUrl);
        if (isCurrent() && currentTarget(settings, task)) return await requestAiHttp(settings, messages, fetch, signal);
        return;
      }
      if (!isCurrent() || !currentTarget(settings, task)) return;
      const requestId = crypto.randomUUID();
      const message: AiRoomRequest = { target: "offscreen", type: "ai-request", nodeId: plan.nodeId!,
        roomId: settings.roomId, model: settings.model || undefined, reasoningEffort: settings.reasoningEffort, task, messages, requestId };
      let settleAbort!: (value: undefined) => void;
      const aborted = new Promise<undefined>(resolve => { settleAbort = resolve; });
      const cancel = () => {
        settleAbort(undefined);
        const cancellation: AiRoomCancel = { target: "offscreen", type: "ai-cancel", requestId };
        void chrome.runtime.sendMessage(cancellation).catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const reply: AiRoomReply | undefined = await Promise.race([chrome.runtime.sendMessage(message), aborted]);
        if (signal.aborted) return;
        if (reply?.ok && typeof reply.content === "string") return reply.content;
        const known = aiErrorFromCode(!reply?.ok ? reply?.code : undefined);
        if (known) throw known;
        if (!reply?.ok && isMessageKey(reply?.errorCode)) throw new AppError(reply.errorCode);
        throw new MistaiError("UPSTREAM_REQUEST_FAILED", "");
      } finally { signal.removeEventListener("abort", cancel); }
    } finally { clearInterval(heartbeat); }
  }

  async function requestMix<T>(messages: AiMessage[], parse: (content: string) => T | undefined, isValid: () => boolean) {
    const settings = resolveAiTarget(data().settings, "mix");
    if (!settings || !hasAiConsent(data(), "mix")) return;
    const signal = mixRequests.signal;
    const generation = deps.getGeneration();
    const settingsCurrent = () => !signal.aborted && generation === deps.getGeneration()
      && currentTarget(settings, "mix");
    const isCurrent = () => settingsCurrent() && isValid();
    return serialize(async () => {
      try {
        const content = await request(settings, "mix", messages, signal, isCurrent);
        if (content === undefined || !isCurrent()) return;
        const result = parse(content);
        await deps.run(async () => {
          if (!isCurrent()) return;
          const status = { ...data().aiStatus, providers: data().aiStatus?.providers ?? [] };
          await deps.save({ aiStatus: result !== undefined ? { ...status, lastSuccessAt: Date.now() }
            : { ...status, lastFailureAt: Date.now(), error: "errAiMixResponseParse" } });
        });
        return isCurrent() ? result : undefined;
      } catch (error) {
        await deps.run(async () => {
          if (isCurrent()) await deps.save({ aiStatus: { ...data().aiStatus, providers: data().aiStatus?.providers ?? [],
            ...aiFailureStatus(error, "errAiRequestFailed") } });
        });
        return;
      } finally {
        await deps.run(async () => {
          if (settingsCurrent() && data().aiStatus?.running) await deps.save({ aiStatus: { ...data().aiStatus!, running: false } });
        });
      }
    });
  }

  /**
   * One listener-confirmed request on a task's destination (text-to-playlist, lyrics translation). Unlike mixes there
   * is no local fallback, so every failure is thrown for the page to show. Content is never logged.
   */
  async function requestConfirmed<T>(
    task: AiTaskId, codes: ConfirmedRequestCodes, messages: AiMessage[], parse: (content: string) => T | undefined, signal: AbortSignal,
    /** The destination and AI settings revision the listener confirmed. */
    confirmed: { consentTarget: string; aiRevision: string },
  ): Promise<T> {
    const settings = resolveAiTarget(data().settings, task);
    if (!settings || !hasAiConsent(data(), task)) throw new AppError(codes.consent);
    const shared = mixRequests.signal;
    const combined = AbortSignal.any([shared, signal]);
    const generation = deps.getGeneration();
    const targetCurrent = () => generation === deps.getGeneration() && currentTarget(settings, task)
      && aiTarget(settings) === confirmed.consentTarget && data().settings.ai.updatedAt === confirmed.aiRevision;
    const isCurrent = () => !combined.aborted && targetCurrent();
    // The listener's own cancel differs from an interruption by a settings change (aiQueue.cancel).
    const interrupted = () => signal.aborted ? new AppError(codes.canceled)
      : shared.aborted || !targetCurrent() ? new AppError("aiSongsTheEndpointChangedDuringConfirmationPleaseTryAgain") : undefined;
    const status = () => ({ ...data().aiStatus, providers: data().aiStatus?.providers ?? [] });
    if (!targetCurrent()) throw new AppError("aiSongsTheEndpointChangedDuringConfirmationPleaseTryAgain");
    return serialize(async () => {
      try {
        const content = await request(settings, task, messages, combined, isCurrent);
        if (content === undefined || !isCurrent()) {
          throw interrupted() ?? new AppError(reserveAiRequest(data().aiRequestTimes ?? [], Date.now()) ? codes.unavailable : "errAiHourlyLimit");
        }
        if (content.length > AI_RESPONSE_LIMIT) throw new AppError(codes.tooLong);
        const result = parse(content);
        if (result === undefined) throw new AppError(codes.invalid);
        await deps.run(async () => { if (isCurrent()) await deps.save({ aiStatus: { ...status(), lastSuccessAt: Date.now() } }); });
        return result;
      } catch (error) {
        const stop = interrupted();
        if (stop) throw stop;
        await deps.run(async () => {
          if (isCurrent()) await deps.save({ aiStatus: { ...status(), ...aiFailureStatus(error, "errAiRequestFailed") } });
        });
        if (error instanceof AppError) throw error;
        throw redactMistaiError(error) ?? new AppError("errAiRequestFailed");
      } finally {
        await deps.run(async () => {
          if (generation === deps.getGeneration() && currentTarget(settings, task) && data().aiStatus?.running) {
            await deps.save({ aiStatus: { ...data().aiStatus!, running: false } });
          }
        });
      }
    });
  }

  const requestPlaylist = <T>(messages: AiMessage[], parse: (content: string) => T | undefined, signal: AbortSignal,
    confirmed: { consentTarget: string; aiRevision: string }) => requestConfirmed("playlist", PLAYLIST_CODES, messages, parse, signal, confirmed);
  const requestLyrics = <T>(messages: AiMessage[], parse: (content: string) => T | undefined, signal: AbortSignal,
    confirmed: { consentTarget: string; aiRevision: string }) => requestConfirmed("lyrics", LYRICS_CODES, messages, parse, signal, confirmed);

  async function cacheTags(key: string | undefined, result: AiCachedTags): Promise<void> {
    if (!key) return;
    const cache = { ...data().aiTagCache };
    delete cache[key];
    cache[key] = result;
    await deps.save({ aiTagCache: Object.fromEntries(Object.entries(cache).slice(-500)) });
  }

  // Automatic tagging waits for the free info check so songs with free tags are never sent to AI.
  // A manual run also includes songs whose info check failed (e.g. MusicBrainz returning 503).
  function infoSettled(entry: LibraryEntry, manual: boolean): boolean {
    return entry.metaCheckedAt !== undefined || (manual && deps.metadataCheckFailed?.(entry) === true);
  }

  function pendingEntry(entry: LibraryEntry, manual = false): LibraryEntry | undefined {
    const current = deps.findCurrent(entry);
    if (current && infoSettled(current, manual) && deps.metadataAllowed(current) && needsAiTagging(current)) return current;
  }

  function dueNameLookup(entry: LibraryEntry, now: number) {
    const lookup = entry.aiNameLookup;
    if (deps.metadataAllowed(entry) && entry.aiTitleFallback && entry.aiNameCheckedAt === undefined && lookup && lookup.retryAt <= now) return lookup;
  }

  async function processNames(signal: AbortSignal, isCurrent: () => boolean): Promise<void> {
    const entries = await deps.run(async () => {
      const now = Date.now();
      return isCurrent() ? data().library.filter((entry) => !isAiSongTrack(entry.track) && dueNameLookup(entry, now)) : [];
    });
    for (const entry of entries) {
      const planned = await deps.run(async () => {
        if (!isCurrent()) return;
        const current = deps.findCurrent(entry);
        const lookup = current && dueNameLookup(current, Date.now());
        if (current && lookup) return { current, lookup };
      });
      if (!planned || !isCurrent()) continue;
      const { current: source, lookup } = planned;
      let name: AiNameProposal | undefined;
      let failed = false;
      try {
        const canSend = () => {
          if (!isCurrent()) return false;
          const current = deps.findCurrent(source);
          return !!current && current.aiNameLookup === lookup && deps.metadataAllowed(current);
        };
        name = await verifyAiName(source, lookup, deps.getMetadataDeps(signal, canSend), source.aiVideoSource);
      } catch {
        failed = true;
      }
      await deps.run(async () => {
        if (!isCurrent()) return;
        const current = deps.findCurrent(source);
        if (!current?.aiTitleFallback || current.aiNameLookup !== lookup
          || current.aiVideoSource !== source.aiVideoSource || current.track.title !== source.track.title
          || current.track.artist !== source.track.artist || current.track.durationSec !== source.track.durationSec) return;
        const now = Date.now();
        const status = data().aiStatus;
        if (failed) {
          const updated = { ...current, aiNameLookup: { ...lookup, ...metadataRetry(lookup.failures, now) } };
          await deps.save({
            library: data().library.map((item) => item === current ? updated : item),
            aiStatus: { ...status, providers: status?.providers ?? [], lastFailureAt: now, error: nameLookupError, errorCode: undefined },
          });
          return;
        }
        if (name) {
          const before = aiCacheKey(current.track);
          const after = aiCacheKey({ ...current.track, ...name });
          const cached = before ? data().aiTagCache?.[before] : undefined;
          if (after && after !== before && cached && !data().aiTagCache?.[after]) {
            await cacheTags(after, { checkedAt: cached.checkedAt, tags: resolveAiTags(cached.tags) });
          }
        }
        await deps.apply(current, { nameCheckedAt: now, name });
        if (status?.error === nameLookupError && !data().library.some((item) => item.aiNameLookup?.failures)) {
          await deps.save({ aiStatus: { ...status, error: undefined, errorCode: undefined } });
        }
      });
    }
  }

  async function processNameProposals(signal: AbortSignal, isCurrent: () => boolean): Promise<void> {
    const settings = resolveAiTarget(data().settings, "name");
    if (!settings || !hasAiConsent(data(), "name")) return;
    const tagging = resolveAiTarget(data().settings, "tagging");
    const combined = !!tagging && hasAiConsent(data(), "tagging") && combinedNames(tagging);
    const pendingName = (entry: LibraryEntry) => canSendTrackToAi(entry) && entry.metaCheckedAt !== undefined
      && deps.metadataAllowed(entry) && entry.aiTitleFallback && entry.aiNameCheckedAt === undefined && !entry.aiNameLookup
      && !(combined && needsAiTagging(entry));
    const entries = await deps.run(async () => isCurrent() ? data().library.filter(pendingName) : []);
    for (let offset = 0; offset < entries.length && isCurrent(); offset += AI_BATCH_SIZE) {
      const batch = entries.slice(offset, offset + AI_BATCH_SIZE);
      const canSend = () => isCurrent() && currentTarget(settings, "name")
        && batch.every(entry => { const current = deps.findCurrent(entry); return !!current && pendingName(current); });
      await serialize(async () => {
        try {
          if (!canSend()) return;
          const messages = buildNameMessages(batch);
          let content = await request(settings, "name", messages, signal, canSend);
          if (content === undefined || !canSend()) return;
          let results: AiTagResult[];
          try { results = parseTaggingResponse(content, batch.length); }
          catch (error) {
            if (!(error instanceof InvalidAiResponseError)) throw error;
            content = await request(settings, "name", messages, signal, canSend);
            if (content === undefined || !canSend()) return;
            results = parseTaggingResponse(content, batch.length);
          }
          for (const result of results) await deps.run(async () => {
            if (!isCurrent() || !currentTarget(settings, "name")) return;
            const entry = batch[result.i];
            const current = deps.findCurrent(entry);
            if (!current || !pendingName(current) || current.track.title !== entry.track.title || current.track.artist !== entry.track.artist) return;
            await deps.apply(current, { nameProposal: result.artist && result.title ? { artist: result.artist, title: result.title } : null });
          });
        } catch (error) {
          await deps.run(async () => {
            if (isCurrent() && currentTarget(settings, "name")) await deps.save({ aiStatus: {
              ...data().aiStatus, providers: data().aiStatus?.providers ?? [],
              ...aiFailureStatus(error, "errAiNameCandidatesFailed"),
            } });
          });
        } finally {
          await deps.run(async () => {
            if (isCurrent() && data().aiStatus?.running) await deps.save({ aiStatus: { ...data().aiStatus!, running: false } });
          });
        }
      });
    }
  }

  async function processBatch(entries: LibraryEntry[], settings: AiTarget, signal: AbortSignal, isCurrent: () => boolean,
    onProcessed: () => void, manual = false): Promise<TaggingBatchResult> {
    const generation = deps.getGeneration();
    const includeNames = combinedNames(settings);
    const plan = await deps.run(async () => {
      if (!isCurrent()) return;
      const batch: LibraryEntry[] = [];
      for (const entry of entries) {
        const current = pendingEntry(entry, manual);
        if (!current) continue;
        const key = aiCacheKey(current.track);
        const cached = key ? data().aiTagCache?.[key] : undefined;
        if (cached && (!includeNames || !current.aiTitleFallback || cached.nameProposal !== undefined)) {
          await deps.apply(current, { checkedAt: cached.checkedAt, tags: resolveAiTags(cached.tags),
            ...(includeNames && cached.nameProposal !== undefined ? { nameProposal: cached.nameProposal } : {}) });
          onProcessed();
        } else batch.push(current);
      }
      return batch;
    });
    if (!plan) return { proceed: false };
    const batch = plan;
    if (!batch.length) return { proceed: true };
    const messages = buildTaggingMessages(batch, includeNames);
    const previousStatus = data().aiStatus;
    const stalled = (): TaggingBatchResult => {
      const status = data().aiStatus;
      const { error, errorCode, lastFailureAt } = status ?? {};
      return { proceed: false, failure: error && lastFailureAt !== undefined && status !== previousStatus
        ? { error, errorCode, lastFailureAt } : aiFailureStatus(undefined, "errAiResponseFailed") };
    };

    try {
      const canSend = () => isCurrent() && (!includeNames || combinedNames(settings)) && batch.every(entry => !!pendingEntry(entry, manual));
      const content = await request(settings, "tagging", messages, signal, canSend);
      if (content === undefined || !canSend()) return stalled();
      let results: AiTagResult[];
      try {
        results = parseTaggingResponse(content, batch.length);
      } catch (error) {
        if (!(error instanceof InvalidAiResponseError)) throw error;
        const retry = await request(settings, "tagging", messages, signal, canSend);
        if (retry === undefined || !canSend()) return stalled();
        results = parseTaggingResponse(retry, batch.length);
      }
      for (const result of results) {
        if (!isCurrent()) return { proceed: false };
        const entry = batch[result.i];
        await deps.run(async () => {
          if (!isCurrent()) return;
          const current = pendingEntry(entry, manual);
          if (!current || current.track.title !== entry.track.title || current.track.artist !== entry.track.artist) return;
          const { tags, artist, title } = result;
          const enrichment: AiCachedTags = { checkedAt: Date.now(), tags };
          if (includeNames && entry.aiTitleFallback) enrichment.nameProposal = artist && title ? { artist, title } : null;
          await cacheTags(aiCacheKey(entry.track), enrichment);
          await deps.apply(current, enrichment);
          onProcessed();
        });
      }
      await deps.run(async () => {
        if (!isCurrent()) return;
        await deps.save({ aiStatus: { ...data().aiStatus, providers: data().aiStatus?.providers ?? [],
          lastSuccessAt: Date.now() } });
      });
      return { proceed: true };
    } catch (error) {
      return { proceed: error instanceof InvalidAiResponseError,
        failure: aiFailureStatus(error, "errAiRequestFailed") };
    } finally {
      await deps.run(async () => {
        if (generation === deps.getGeneration() && currentTarget(settings, "tagging") && data().aiStatus?.running) {
          await deps.save({ aiStatus: { ...data().aiStatus!, running: false } });
        }
      });
    }
  }

  function schedule(manual = false): void {
    if (!taggingEnabled()) return;
    requested = true;
    manualRequested ||= manual;
    if (active) return;
    const controller = new AbortController();
    const generation = deps.getGeneration();
    active = controller;
    void (async () => {
      while (requested && !controller.signal.aborted) {
        requested = false;
        const manualRun = manualRequested;
        manualRequested = false;
        const { config, localSettings, settings, batches } = await deps.run(async () => ({
          config: data().settings.ai, localSettings: data().settings.aiLocal,
          settings: resolveAiTarget(data().settings, "tagging"),
          batches: aiBatches(data().library.filter((entry) => infoSettled(entry, manualRun) && deps.metadataAllowed(entry))),
        }));
        if (!taggingEnabled()) return;
        const isCurrent = () => !controller.signal.aborted && generation === deps.getGeneration()
          && taggingEnabled() && data().settings.ai === config && data().settings.aiLocal === localSettings;
        const total = settings && hasAiConsent(data(), "tagging") ? batches.reduce((count, batch) => count + batch.length, 0) : 0;
        const reportProgress = manualRun || total > 0;
        let processed = 0;
        if (reportProgress) await deps.run(async () => {
          if (isCurrent()) await deps.save({ aiStatus: { ...data().aiStatus, providers: data().aiStatus?.providers ?? [],
            running: true, error: undefined, errorCode: undefined, tagging: { state: "running", total, processed } } });
        });
        await processNames(controller.signal, isCurrent);
        await processNameProposals(controller.signal, isCurrent);
        await processNames(controller.signal, isCurrent);
        let failure: TaggingBatchResult["failure"];
        if (settings && hasAiConsent(data(), "tagging")) {
          for (const batch of batches) {
            const result = await serialize(() => processBatch(batch, settings, controller.signal, isCurrent, () => { processed++; }, manualRun));
            failure = result.failure ?? failure;
            await processNames(controller.signal, isCurrent);
            await deps.run(async () => {
              if (!isCurrent()) return;
              const status = data().aiStatus;
              await deps.save({ aiStatus: { ...status, providers: status?.providers ?? [], ...result.failure,
                tagging: { state: "running", total, processed } } });
            });
            if (!result.proceed || !isCurrent()) break;
          }
        }
        if (reportProgress) await deps.run(async () => {
          if (!isCurrent()) return;
          const status = data().aiStatus;
          await deps.save({ aiStatus: { ...status, providers: status?.providers ?? [], running: false, ...failure,
            tagging: { state: failure ? "failed" : total ? "completed" : "empty", total, processed } } });
        });
      }
    })().catch(async error => {
      await deps.run(async () => {
        if (controller.signal.aborted || generation !== deps.getGeneration() || !taggingEnabled()) return;
        const status = data().aiStatus;
        await deps.save({ aiStatus: { ...status, providers: status?.providers ?? [], running: false,
          ...aiFailureStatus(error, "errAiTaggingFailed"),
          tagging: { total: status?.tagging?.total ?? 0, processed: status?.tagging?.processed ?? 0, state: "failed" } } });
      });
    }).finally(async () => {
      try {
        await deps.run(async () => {
          const status = data().aiStatus;
          if (status?.tagging?.state === "running") {
            await deps.save({ aiStatus: { ...status, running: false, tagging: { ...status.tagging, state: "cancelled" } } });
          }
        });
      } finally {
        active = undefined;
        if (requested) schedule();
      }
    }).catch(() => { /* Status persistence itself failed. The queue can still run again. */ });
  }

  function stopTagging(): void {
    requested = false;
    manualRequested = false;
    active?.abort();
  }

  return { schedule, requestMix, requestPlaylist, requestLyrics, stopTagging, cancel: () => {
    stopTagging();
    mixRequests.abort();
    mixRequests = new AbortController();
  } };
}
