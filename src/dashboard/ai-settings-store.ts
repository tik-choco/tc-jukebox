import { localizedMessage as t } from "../shared/localized-message";
import { formatAppError } from "../shared/app-error";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { emptyLlmConfig, isNetworkProviderBaseUrl, roomIdFromBaseUrl } from "@tik-choco/mistai/llm-config";
import type { LlmConfigStore, SharedLlmConfigV1 } from "@tik-choco/mistai/llm-config";
import type { LlmLocalSettings, LlmSettingsLocalAdapter } from "@tik-choco/mistai/preact";
import { mergeModelInfo } from "@tik-choco/mistai";
import { AI_TASKS, aiHttpsPermission, emptyAiLocalSettings, normalizeAiBaseUrl, parseAiConfig, parseAiLocalSettings, resolveAiTarget } from "../shared/ai-config";
import type { AiStatus, AiTarget, AiTaskId } from "../shared/ai-config";
import { aiTarget, aiTargetRequiresApproval, confirmAiUse } from "../shared/ai-consent";
import type { AiConsent } from "../shared/ai-consent";
import { confirmDialog } from "../shared/confirm-dialog";
import type { AiSettingsUpdateResult } from "../shared/messages";

type Configuration = { ai: SharedLlmConfigV1; aiLocal: LlmLocalSettings };
type Saved = Configuration & { aiConsent?: AiConsent };
type Edit = { value: Configuration; removeKey: boolean };
type Options = {
  settings?: SharedLlmConfigV1;
  localSettings?: LlmLocalSettings;
  aiConsent?: AiConsent;
  consentPending: boolean;
  status?: AiStatus;
  onSaved?: () => void;
  setNotice: (message: string) => void;
};

const revisionConflict = t("aiSettingsStoreAISettingsChangedReviewTheCurrentSettings");
const permissionDenied = t("aiSettingsStorePermissionToConnectToTheAPIWasDenied");
const saveFailed = t("aiSettingsStoreCouldNotSaveAISettings");

async function requestOrigins(origins: string[]): Promise<boolean> {
  return !origins.length || chrome.permissions.request({ origins });
}

/** Call directly from the confirmation click so Chrome sees the user gesture. */
export function requestAiOrigin(baseUrl: string): Promise<boolean> {
  const origin = aiHttpsPermission(baseUrl);
  return requestOrigins(origin ? [origin] : []);
}

const configuredTargets = (config: Configuration) => AI_TASKS.flatMap(({ id }) => {
  const target = resolveAiTarget(config, id as AiTaskId);
  return target ? [target] : [];
});

async function approveChanges(before: Saved, next: Configuration, isCurrent: () => boolean, setNotice: Options["setNotice"]) {
  const approved = new Set([before.aiConsent?.target, ...(before.aiConsent?.targets ?? [])]);
  const previous = configuredTargets(before);
  const targets = new Map<string, AiTarget>();
  for (const target of configuredTargets(next)) targets.set(JSON.stringify([aiTarget(target), target.apiKey]), target);

  const request = (origins: string[]) => async () => {
    if (!isCurrent()) return false;
    try {
      if (await requestOrigins(origins)) return true;
    } catch {
      setNotice(t("aiSettingsStoreCouldNotCheckPermissionToConnectToThe"));
      return false;
    }
    setNotice(permissionDenied);
    return false;
  };
  const approvals = new Set<string>();
  const allowedOrigins = new Set<string>();
  for (const target of targets.values()) {
    const key = aiTarget(target);
    const origin = target.mode === "http" ? aiHttpsPermission(target.baseUrl) : undefined;
    const allowed = !origin || allowedOrigins.has(origin) || await chrome.permissions.contains({ origins: [origin] });
    if (!isCurrent()) throw new Error(revisionConflict);
    const old = previous.find(value => aiTarget(value) === key && (!target.apiKey || value.apiKey === target.apiKey));
    if (!approved.has(key) || !allowed || aiTargetRequiresApproval(old, target)) {
      if (!await confirmAiUse(target, request(origin && !allowedOrigins.has(origin) ? [origin] : []))) return;
      approvals.add(key);
    }
    if (origin) allowedOrigins.add(origin);
  }

  // A newly enabled HTTPS connection can require host access before it has a model.
  const newHosts = new Map<string, string>();
  for (const provider of next.ai.providers) {
    const old = before.ai.providers.find(item => item.id === provider.id);
    if (provider.enabled === false || old?.baseUrl === provider.baseUrl && old.enabled !== false) continue;
    const url = normalizeAiBaseUrl(provider.baseUrl);
    const origin = url && aiHttpsPermission(url);
    if (origin && !allowedOrigins.has(origin)) newHosts.set(origin, url);
  }
  for (const origin of newHosts.keys()) {
    if (await chrome.permissions.contains({ origins: [origin] })) newHosts.delete(origin);
  }
  if (!isCurrent()) throw new Error(revisionConflict);
  if (newHosts.size && !await confirmDialog({
    title: t("aiSettingsStoreAllowAccessToTheAPI"),
    confirmLabel: t("aiSettingsStoreAllowConnection"),
    sections: [{ title: t("aiSettingsStoreEndpoint"), items: [...newHosts.values()] }],
    onConfirm: request([...newHosts.keys()]),
  })) return;
  return [...approvals];
}

function withRoomModels(ai: SharedLlmConfigV1, status?: AiStatus): SharedLlmConfigV1 {
  const rooms = status?.rooms;
  if (!rooms) return ai;
  return { ...ai, providers: ai.providers.map(provider => {
    if (!isNetworkProviderBaseUrl(provider.baseUrl)) return provider;
    const id = roomIdFromBaseUrl(provider.baseUrl);
    const peers = Object.hasOwn(rooms, id) ? rooms[id].providers : [];
    const models = peers.flatMap(peer => peer.models);
    if (!models.length) return provider;
    const live = new Set(models);
    const cachedInfo = Object.entries(provider.modelInfo ?? {}).filter(([model]) => !live.has(model));
    const modelInfo = Object.fromEntries([...cachedInfo, ...Object.entries(mergeModelInfo(
      peers.map(peer => ({ nodeId: peer.peerId, modelInfo: peer.modelInfo })),
    ))]);
    return { ...provider, models: [...new Set([...(provider.models ?? []), ...models])], modelInfo };
  }) };
}

export function useAiSettingsStore(options: Options) {
  const { settings, localSettings, aiConsent, status } = options;
  const [view, render] = useState<Configuration>(() => ({ ai: settings ?? emptyLlmConfig(), aiLocal: localSettings ?? emptyAiLocalSettings() }));
  const saved = useRef<Saved>({ ...view, aiConsent });
  const observed = useRef(saved.current);
  // Storage notifications may arrive after several consecutive saves have been acknowledged.
  const unobservedRevisions = useRef(new Set<string>());
  const live = useRef(view);
  const latest = useRef(options);
  latest.current = options;
  const visible = useRef(withRoomModels(view.ai, status));
  const listeners = useMemo(() => new Set<() => void>(), []);
  const work = useRef<{ queue: Edit[]; staged?: Edit; running: boolean; sending: boolean; lastNotice: number }>({
    queue: [], running: false, sending: false, lastNotice: -Infinity,
  });
  const write = useRef<(value: Configuration) => void>(() => {});

  function publish(value: Configuration) {
    live.current = value;
    visible.current = withRoomModels(value.ai, latest.current.status);
    render(value);
    listeners.forEach(fn => fn());
  }

  function restore() {
    work.current.queue.length = 0;
    work.current.staged = undefined;
    publish(saved.current);
  }

  function syncObserved() {
    const next = observed.current;
    if (next.ai.updatedAt === saved.current.ai.updatedAt) {
      unobservedRevisions.current.clear();
    } else if (!unobservedRevisions.current.delete(next.ai.updatedAt)) {
      unobservedRevisions.current.clear();
      saved.current = next;
      restore();
    }
  }

  const revision = settings?.updatedAt ?? "";
  useLayoutEffect(() => {
    if (observed.current.ai.updatedAt === revision) return;
    observed.current = { ai: settings ?? emptyLlmConfig(), aiLocal: localSettings ?? emptyAiLocalSettings(), aiConsent };
    if (!work.current.sending) syncObserved();
  }, [revision]);
  useLayoutEffect(() => {
    visible.current = withRoomModels(live.current.ai, status);
    listeners.forEach(fn => fn());
  }, [status]);

  async function drain() {
    const state = work.current;
    if (state.running) return;
    state.running = true;
    try {
      while (state.queue.length) {
        const { value, removeKey } = state.queue.shift()!;
        const base = saved.current;
        const isCurrent = () => saved.current === base && (removeKey || !latest.current.consentPending);
        latest.current.setNotice("");
        if (!isCurrent()) throw new Error(revisionConflict);
        const ai = parseAiConfig({ ...value.ai, updatedAt: base.ai.updatedAt });
        const aiLocal = parseAiLocalSettings(value.aiLocal);
        if (JSON.stringify(ai) === JSON.stringify(base.ai) && JSON.stringify(aiLocal) === JSON.stringify(base.aiLocal)) continue;
        const aiApprovals = removeKey ? [] : await approveChanges(base, { ai, aiLocal }, isCurrent, message => latest.current.setNotice(message));
        if (!isCurrent()) throw new Error(revisionConflict);
        if (!aiApprovals) { restore(); return; }

        const seen = observed.current;
        state.sending = true;
        try {
          const reply: AiSettingsUpdateResult | undefined = await chrome.runtime.sendMessage({
            target: "background", type: "settings-update", settings: { ai, aiLocal }, aiApprovals, aiRevision: base.ai.updatedAt,
          });
          if (reply?.ok === false) throw new Error(formatAppError(reply));
          if (!reply?.ok || typeof reply.aiRevision !== "string") throw new Error(saveFailed);
          saved.current = { ai: { ...ai, updatedAt: reply.aiRevision }, aiLocal, aiConsent: reply.aiConsent };
          if (reply.aiRevision !== base.ai.updatedAt) unobservedRevisions.current.add(reply.aiRevision);
          if (Date.now() - state.lastNotice >= 2500) {
            state.lastNotice = Date.now();
            latest.current.onSaved?.();
          }
        } finally {
          state.sending = false;
          if (observed.current !== seen) syncObserved();
        }
      }
      if (!state.staged) publish(saved.current);
    } catch (error) {
      restore();
      latest.current.setNotice(error instanceof Error && error.message ? formatAppError(error) : saveFailed);
    } finally {
      state.running = false;
    }
  }

  useLayoutEffect(() => {
    const state = work.current;
    if (!state.staged) return;
    // Publish the edit before saving so mistai's inputs can reset on rollback.
    state.queue.push(state.staged);
    state.staged = undefined;
    void drain();
  }, [view]);

  function enqueue(value: Configuration, removeKey = false) {
    const state = work.current;
    if (state.staged?.removeKey === removeKey) {
      state.staged.value = value;
      publish(value);
      return;
    }
    if (state.staged) state.queue.push(state.staged);
    // A model selection writes both the selection and recent models synchronously.
    state.staged = { value, removeKey };
    publish(value);
  }
  write.current = enqueue;

  const adapters = useMemo(() => {
    const subscribe = (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    };
    const configStore: LlmConfigStore = {
      get: () => visible.current,
      set(value) {
        const ai = { ...value, providers: value.providers.map(provider => {
          if (!isNetworkProviderBaseUrl(provider.baseUrl)) return provider;
          const stored = live.current.ai.providers.find(item => item.id === provider.id);
          return stored ? { ...provider, models: stored.models, modelInfo: stored.modelInfo } : provider;
        }) };
        write.current({ ...live.current, ai });
      },
      subscribe,
    };
    const adapter: LlmSettingsLocalAdapter = {
      get: () => live.current.aiLocal,
      set: aiLocal => write.current({ ...live.current, aiLocal }),
      subscribe,
    };
    return { configStore, adapter };
  }, [listeners]);

  return { ...adapters, view, get: () => live.current, saving: () => work.current.running || !!work.current.staged,
    editConfig: (edit: (ai: SharedLlmConfigV1) => void, removeKey = false) => {
      const ai = structuredClone(live.current.ai);
      edit(ai);
      enqueue({ ...live.current, ai }, removeKey);
    },
  };
}
