import type { LibraryEntry } from "../core/types";
import { aiHttpsPermission } from "../shared/ai-config";
import type { AiCachedTags, AiEnrichment, AiMessage, AiNameProposal, AiSettings } from "../shared/ai-config";
import { requestAiHttp } from "../shared/ai-http";
import {
  aiBatches, aiCacheKey, buildTaggingMessages, InvalidAiResponseError, needsAiTagging, parseTaggingResponse, reserveAiRequest,
} from "../shared/ai-tagging";
import type { AiTagResult } from "../shared/ai-tagging";
import type { AiRoomReply, AiRoomRequest } from "../shared/messages";
import { metadataRetry } from "../shared/metadata";
import type { MetadataDeps } from "../shared/metadata";
import type { LocalData } from "../shared/storage";
import { verifyAiName } from "./ai-name";

const nameLookupError = "iTunes で曲名を確認できませんでした。";

interface QueueDeps {
  run<T>(task: () => Promise<T>): Promise<T>;
  getData(): LocalData;
  save(patch: Partial<LocalData>): Promise<void>;
  findCurrent(entry: LibraryEntry): LibraryEntry | undefined;
  apply(entry: LibraryEntry, result: AiEnrichment): Promise<void>;
  getMetadataDeps(): MetadataDeps;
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
  const taggingEnabled = () => data().settings.aiTaggingEnabled;

  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = pending.then(task);
    pending = next.then(() => {}, () => {});
    return next;
  }

  async function request(settings: AiSettings, messages: AiMessage[], signal: AbortSignal, isCurrent: () => boolean) {
    const plan = await deps.run(async () => {
      if (!isCurrent() || settings.mode === "none") return;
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
    if (!plan || !isCurrent()) return;
    // Keep the worker alive during the existing HTTP and room request timeouts.
    const heartbeat = setInterval(() => {
      void chrome.storage.local.get("aiRequestTimes").catch(() => {});
    }, 20_000);
    try {
      if (settings.mode === "http") {
        await requireAiHost(settings.baseUrl);
        if (isCurrent()) return await requestAiHttp(settings, messages, fetch, signal);
        return;
      }
      const message: AiRoomRequest = { target: "offscreen", type: "ai-request", nodeId: plan.nodeId!,
        roomId: settings.roomId, model: settings.model || undefined, messages };
      const reply: AiRoomReply | undefined = await chrome.runtime.sendMessage(message);
      if (reply?.ok && typeof reply.content === "string") return reply.content;
      throw new Error("AI Network から応答を取得できませんでした。");
    } finally { clearInterval(heartbeat); }
  }

  async function requestMix<T>(messages: AiMessage[], parse: (content: string) => T | undefined, isValid: () => boolean) {
    const settings = data().settings.ai;
    if (settings.mode === "none") return;
    const signal = mixRequests.signal;
    const settingsCurrent = () => !signal.aborted && data().settings.ai === settings;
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
    if (current?.metaCheckedAt !== undefined && needsAiTagging(current)) return current;
  }

  function dueNameLookup(entry: LibraryEntry, now: number) {
    const lookup = entry.aiNameLookup;
    if (entry.aiTitleFallback && entry.aiNameCheckedAt === undefined && lookup && lookup.retryAt <= now) return lookup;
  }

  async function processNames(isCurrent: () => boolean): Promise<void> {
    const entries = await deps.run(async () => {
      const now = Date.now();
      return isCurrent() ? data().library.filter((entry) => dueNameLookup(entry, now)) : [];
    });
    for (const entry of entries) {
      const planned = await deps.run(async () => {
        if (!isCurrent()) return;
        const current = deps.findCurrent(entry);
        const lookup = current && dueNameLookup(current, Date.now());
        if (current && lookup) return { current, lookup };
      });
      if (!planned) continue;
      const { current: source, lookup } = planned;
      let name: AiNameProposal | undefined;
      let failed = false;
      try {
        name = await verifyAiName(source, lookup, deps.getMetadataDeps(), source.aiVideoSource);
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
            await cacheTags(after, { checkedAt: cached.checkedAt, tags: cached.tags });
          }
        }
        await deps.apply(current, { nameCheckedAt: now, name });
        if (status?.error === nameLookupError && !data().library.some((item) => item.aiNameLookup?.failures)) {
          await deps.save({ aiStatus: { ...status, error: undefined } });
        }
      });
    }
  }

  async function processBatch(entries: LibraryEntry[], settings: AiSettings, signal: AbortSignal): Promise<boolean> {
    const isCurrent = () => !signal.aborted && taggingEnabled() && data().settings.ai === settings;
    const plan = await deps.run(async () => {
      if (!isCurrent()) return;
      const batch: LibraryEntry[] = [];
      for (const entry of entries) {
        const current = pendingEntry(entry);
        if (!current) continue;
        const key = aiCacheKey(current.track);
        const cached = key ? data().aiTagCache?.[key] : undefined;
        if (cached && (!current.aiTitleFallback || cached.nameProposal !== undefined)) await deps.apply(current, cached);
        else batch.push(current);
      }
      return batch;
    });
    if (!plan) return false;
    const batch = plan;
    if (!batch.length) return true;
    const messages = buildTaggingMessages(batch);

    try {
      const content = await request(settings, messages, signal, isCurrent);
      if (content === undefined || !isCurrent()) return false;
      let results: AiTagResult[];
      try {
        results = parseTaggingResponse(content, batch.length);
      } catch (error) {
        if (!(error instanceof InvalidAiResponseError)) throw error;
        const retry = await request(settings, messages, signal, isCurrent);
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
        // The request queue is still held here, including when tagging was just disabled.
        if (data().settings.ai === settings && data().aiStatus?.running) {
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
    active = controller;
    void (async () => {
      while (requested && !controller.signal.aborted) {
        requested = false;
        const { settings, batches } = await deps.run(async () => ({
          settings: data().settings.ai,
          batches: aiBatches(data().library.filter((entry) => entry.metaCheckedAt !== undefined)),
        }));
        if (settings.mode === "none" || !taggingEnabled()) return;
        const isCurrent = () => !controller.signal.aborted && taggingEnabled() && data().settings.ai === settings;
        await processNames(isCurrent);
        for (const batch of batches) {
          const proceed = await serialize(() => processBatch(batch, settings, controller.signal));
          await processNames(isCurrent);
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
