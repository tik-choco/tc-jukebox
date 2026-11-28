import type { LibraryEntry } from "../core/types";
import { hasAiConsent } from "../shared/ai-consent";
import { aiHttpsPermission } from "../shared/ai-config";
import type { AiCachedTags, AiEnrichment, AiMessage, AiNameProposal, AiSettings } from "../shared/ai-config";
import { requestAiHttp } from "../shared/ai-http";
import {
  aiBatches, aiCacheKey, buildTaggingMessages, InvalidAiResponseError, needsAiTagging, parseTaggingResponse, reserveAiRequest,
  resolveAiTags,
} from "../shared/ai-tagging";
import type { AiTagResult } from "../shared/ai-tagging";
import type { AiRoomCancel, AiRoomReply, AiRoomRequest } from "../shared/messages";
import { metadataRetry } from "../shared/metadata";
import type { MetadataDeps } from "../shared/metadata";
import type { LocalData } from "../shared/storage";
import { verifyAiName } from "./ai-name";
import { isAiSongTrack } from "../shared/ai-songs";

const nameLookupError = "iTunes で曲名を確認できませんでした。";

interface QueueDeps {
  run<T>(task: () => Promise<T>): Promise<T>;
  getData(): LocalData;
  getGeneration(): number;
  save(patch: Partial<LocalData>): Promise<void>;
  findCurrent(entry: LibraryEntry): LibraryEntry | undefined;
  apply(entry: LibraryEntry, result: AiEnrichment): Promise<void>;
  metadataAllowed(entry: LibraryEntry): boolean;
  getMetadataDeps(signal: AbortSignal, isCurrent: () => boolean): MetadataDeps;
}

export async function requireAiHost(baseUrl: string): Promise<void> {
  const origin = aiHttpsPermission(baseUrl);
  if (origin && !await chrome.permissions.contains({ origins: [origin] })) {
    throw new Error("設定画面で API 接続先へのアクセスを許可してください。");
  }
}

export function createAiQueue(deps: QueueDeps) {
  let requested = false;
  let active: AbortController | undefined;
  let mixRequests = new AbortController();
  let pending = Promise.resolve();
  const data = deps.getData;
  const taggingEnabled = () => hasAiConsent(data()) && data().settings.aiTaggingEnabled;

  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = pending.then(task);
    pending = next.then(() => {}, () => {});
    return next;
  }

  async function request(settings: AiSettings, messages: AiMessage[], signal: AbortSignal, isCurrent: () => boolean) {
    const plan = await deps.run(async () => {
      if (!isCurrent() || !hasAiConsent(data()) || settings.mode === "none") return;
      const { aiStatus, nodeId, aiRequestTimes } = data();
      if (settings.mode === "room" && (!nodeId || aiStatus?.roomStatus !== "online" || !aiStatus.providers.length)) return;
      const now = Date.now();
      const reserved = reserveAiRequest(aiRequestTimes ?? [], now);
      if (!reserved) {
        await deps.save({ aiStatus: { ...aiStatus, providers: aiStatus?.providers ?? [], running: false,
          lastFailureAt: now, error: "1 時間あたりの AI リクエスト上限に達しました。" } });
        return;
      }
      await deps.save({ aiRequestTimes: reserved, aiStatus: { ...aiStatus,
        providers: aiStatus?.providers ?? [], running: true, error: undefined } });
      return { nodeId };
    });
    if (!plan || !isCurrent() || !hasAiConsent(data())) return;
    // Keep the worker alive during the existing HTTP and room request timeouts.
    const heartbeat = setInterval(() => {
      void chrome.storage.local.get("aiRequestTimes").catch(() => {});
    }, 20_000);
    try {
      if (settings.mode === "http") {
        await requireAiHost(settings.baseUrl);
        if (isCurrent() && hasAiConsent(data())) return await requestAiHttp(settings, messages, fetch, signal);
        return;
      }
      if (!isCurrent() || !hasAiConsent(data())) return;
      const requestId = crypto.randomUUID();
      const message: AiRoomRequest = { target: "offscreen", type: "ai-request", nodeId: plan.nodeId!,
        roomId: settings.roomId, model: settings.model || undefined, messages, requestId };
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
      } finally { signal.removeEventListener("abort", cancel); }
      throw new Error("AI Network から応答を取得できませんでした。");
    } finally { clearInterval(heartbeat); }
  }

  async function requestMix<T>(messages: AiMessage[], parse: (content: string) => T | undefined, isValid: () => boolean) {
    const settings = data().settings.ai;
    if (settings.mode === "none" || !hasAiConsent(data())) return;
    const signal = mixRequests.signal;
    const generation = deps.getGeneration();
    const settingsCurrent = () => !signal.aborted && generation === deps.getGeneration()
      && hasAiConsent(data()) && data().settings.ai === settings;
    const isCurrent = () => settingsCurrent() && isValid();
    return serialize(async () => {
      try {
        const content = await request(settings, messages, signal, isCurrent);
        if (content === undefined || !isCurrent()) return;
        const result = parse(content);
        await deps.run(async () => {
          if (!isCurrent()) return;
          const status = { ...data().aiStatus, providers: data().aiStatus?.providers ?? [] };
          await deps.save({ aiStatus: result !== undefined ? { ...status, lastSuccessAt: Date.now() }
            : { ...status, lastFailureAt: Date.now(), error: "AI のミックス応答を読み取れませんでした。" } });
        });
        return isCurrent() ? result : undefined;
      } catch {
        await deps.run(async () => {
          if (isCurrent()) await deps.save({ aiStatus: { ...data().aiStatus, providers: data().aiStatus?.providers ?? [],
            lastFailureAt: Date.now(), error: "AI に接続できないか、応答を取得できませんでした。" } });
        });
        return;
      } finally {
        await deps.run(async () => {
          if (settingsCurrent() && data().aiStatus?.running) await deps.save({ aiStatus: { ...data().aiStatus!, running: false } });
        });
      }
    });
  }

  async function cacheTags(key: string | undefined, result: AiCachedTags): Promise<void> {
    if (!key) return;
    const cache = { ...data().aiTagCache };
    delete cache[key];
    cache[key] = result;
    await deps.save({ aiTagCache: Object.fromEntries(Object.entries(cache).slice(-500)) });
  }

  function pendingEntry(entry: LibraryEntry): LibraryEntry | undefined {
    const current = deps.findCurrent(entry);
    if (current?.metaCheckedAt !== undefined && deps.metadataAllowed(current) && needsAiTagging(current)) return current;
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
            aiStatus: { ...status, providers: status?.providers ?? [], lastFailureAt: now, error: nameLookupError },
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
          await deps.save({ aiStatus: { ...status, error: undefined } });
        }
      });
    }
  }

  async function processBatch(entries: LibraryEntry[], settings: AiSettings, signal: AbortSignal, isCurrent: () => boolean): Promise<boolean> {
    const generation = deps.getGeneration();
    const plan = await deps.run(async () => {
      if (!isCurrent()) return;
      const batch: LibraryEntry[] = [];
      for (const entry of entries) {
        const current = pendingEntry(entry);
        if (!current) continue;
        const key = aiCacheKey(current.track);
        const cached = key ? data().aiTagCache?.[key] : undefined;
        if (cached && (!current.aiTitleFallback || cached.nameProposal !== undefined)) {
          await deps.apply(current, { ...cached, tags: resolveAiTags(cached.tags) });
        } else batch.push(current);
      }
      return batch;
    });
    if (!plan) return false;
    const batch = plan;
    if (!batch.length) return true;
    const messages = buildTaggingMessages(batch);

    try {
      const canSend = () => isCurrent() && batch.every(entry => !!pendingEntry(entry));
      const content = await request(settings, messages, signal, canSend);
      if (content === undefined || !isCurrent()) return false;
      let results: AiTagResult[];
      try {
        results = parseTaggingResponse(content, batch.length);
      } catch (error) {
        if (!(error instanceof InvalidAiResponseError)) throw error;
        const retry = await request(settings, messages, signal, canSend);
        if (retry === undefined || !isCurrent()) return false;
        results = parseTaggingResponse(retry, batch.length);
      }
      for (const result of results) {
        if (!isCurrent()) return false;
        const entry = batch[result.i];
        await deps.run(async () => {
          if (!isCurrent()) return;
          const current = pendingEntry(entry);
          if (!current || current.track.title !== entry.track.title || current.track.artist !== entry.track.artist) return;
          const { tags, artist, title } = result;
          const enrichment: AiCachedTags = { checkedAt: Date.now(), tags };
          if (entry.aiTitleFallback) enrichment.nameProposal = artist && title ? { artist, title } : null;
          await cacheTags(aiCacheKey(entry.track), enrichment);
          await deps.apply(current, enrichment);
        });
      }
      await deps.run(async () => {
        if (!isCurrent()) return;
        await deps.save({ aiStatus: { ...data().aiStatus, providers: data().aiStatus?.providers ?? [],
          lastSuccessAt: Date.now() } });
      });
      return true;
    } catch (error) {
      await deps.run(async () => {
        if (!isCurrent()) return;
        const message = error instanceof InvalidAiResponseError ? error.message : "AI に接続できないか、応答を取得できませんでした。";
        await deps.save({ aiStatus: { ...data().aiStatus, providers: data().aiStatus?.providers ?? [],
          lastFailureAt: Date.now(), error: message } });
      });
      return error instanceof InvalidAiResponseError;
    } finally {
      await deps.run(async () => {
        if (generation === deps.getGeneration() && data().settings.ai === settings && data().aiStatus?.running) {
          await deps.save({ aiStatus: { ...data().aiStatus!, running: false } });
        }
      });
    }
  }

  function schedule(): void {
    if (!taggingEnabled()) return;
    requested = true;
    if (active) return;
    const controller = new AbortController();
    const generation = deps.getGeneration();
    active = controller;
    void (async () => {
      while (requested && !controller.signal.aborted) {
        requested = false;
        const { settings, batches } = await deps.run(async () => ({
          settings: data().settings.ai,
          batches: aiBatches(data().library.filter((entry) => entry.metaCheckedAt !== undefined && deps.metadataAllowed(entry))),
        }));
        if (settings.mode === "none" || !taggingEnabled()) return;
        const isCurrent = () => !controller.signal.aborted && generation === deps.getGeneration()
          && taggingEnabled() && data().settings.ai === settings;
        await processNames(controller.signal, isCurrent);
        for (const batch of batches) {
          const proceed = await serialize(() => processBatch(batch, settings, controller.signal, isCurrent));
          await processNames(controller.signal, isCurrent);
          if (!proceed || !isCurrent()) break;
        }
      }
    })().catch(() => {}).finally(() => {
      active = undefined;
      if (requested) schedule();
    });
  }

  function stopTagging(): void {
    requested = false;
    active?.abort();
  }

  return { schedule, requestMix, stopTagging, cancel: () => {
    stopTagging();
    mixRequests.abort();
    mixRequests = new AbortController();
  } };
}
