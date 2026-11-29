import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { LlmEnvironmentProvider, LlmSettings, Switch } from "@tik-choco/mistai/preact";
import type { LlmLocalSettings } from "@tik-choco/mistai/preact";
import { createProvider, emptyLlmConfig, isNetworkProviderBaseUrl, patchProvider, roomIdFromBaseUrl, setDefaultModel } from "@tik-choco/mistai/llm-config";
import type { LlmConfigStore, LlmProviderV1, SharedLlmConfigV1 } from "@tik-choco/mistai/llm-config";
import { MESSAGES_JA, formatMistaiError, releaseRoomConsumersForCatalog } from "@tik-choco/mistai";
import type { ModelCatalog, ModelFetchStatus } from "@tik-choco/mistai";
import { AI_ROOM_DEFAULT_MODEL, AI_TASKS, aiHttpsPermission, emptyAiLocalSettings, MISTL_BASE_URL, normalizeAiBaseUrl, parseAiConfig, parseAiLocalSettings, resolveAiTarget } from "../shared/ai-config";
import type { AiTaskId } from "../shared/ai-config";
import { aiTarget, aiTargetRequiresApproval, confirmAiModels, confirmAiUse } from "../shared/ai-consent";
import type { AiConsent } from "../shared/ai-consent";
import type { DashboardRequest } from "../shared/messages";
import type { LocalData } from "../shared/storage";

type Command<T = DashboardRequest> = T extends DashboardRequest ? Omit<T, "target"> : never;
const noFetchVoices = async (): Promise<string[]> => [];
const providerConnectionKey = (provider: LlmProviderV1) => JSON.stringify([provider.baseUrl, provider.apiKey, provider.enabled !== false]);
type Props = {
  settings?: SharedLlmConfigV1;
  localSettings?: LlmLocalSettings;
  consentPending?: boolean;
  aiConsent?: AiConsent;
  taggingEnabled?: boolean;
  status: LocalData["aiStatus"];
  pending: boolean;
  send: (message: Command, success?: string) => Promise<boolean>;
};

/** Invoke in the originating click or confirm-dialog confirmation callback. */
export async function requestAiOrigin(baseUrl: string): Promise<boolean> {
  const origin = aiHttpsPermission(baseUrl);
  return origin ? chrome.permissions.request({ origins: [origin] }) : true;
}

function modelList(reply: unknown): string[] | undefined {
  if (!reply || typeof reply !== "object") return;
  const result = reply as { ok?: unknown; models?: unknown };
  if (result.ok !== true || !Array.isArray(result.models)) return;
  return [...new Set(result.models.filter((model): model is string => typeof model === "string" && model.length > 0 && model.length <= 200))].slice(0, 1000);
}

export function AiSettingsPanel({ settings, localSettings, taggingEnabled = true, status, pending, send, consentPending = true, aiConsent }: Props) {
  const [draft, setDraft] = useState(() => structuredClone(settings ?? emptyLlmConfig()));
  const [local, setLocal] = useState(() => structuredClone(localSettings ?? emptyAiLocalSettings()));
  const [manual, setManual] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const current = useRef({ settings, localSettings, draft, local, consentPending, busy });
  current.current = { settings, localSettings, draft, local, consentPending, busy };
  useEffect(() => { setDraft(structuredClone(settings ?? emptyLlmConfig())); setLocal(structuredClone(localSettings ?? emptyAiLocalSettings())); }, [settings?.updatedAt, !!settings]);
  const localRef = useRef(local);
  localRef.current = local;
  const adapter = useMemo(() => ({ get: () => localRef.current, set: (value: LlmLocalSettings) => { localRef.current = value; setLocal(value); } }), []);
  const disabled = pending || busy || consentPending;
  const approvedTargets = new Set([aiConsent?.target, ...(aiConsent?.targets ?? [])]);
  const savedConfiguration = { ai: settings ?? emptyLlmConfig(), aiLocal: localSettings };
  const canTag = (["tagging", "name"] as const).some(task => {
    const target = resolveAiTarget(savedConfiguration, task);
    return target && approvedTargets.has(aiTarget(target));
  });
  const unchanged = (config: SharedLlmConfigV1, taskSettings: LlmLocalSettings, revision: string) =>
    !current.current.consentPending && (current.current.settings?.updatedAt ?? "") === revision
    && JSON.stringify(current.current.draft) === JSON.stringify(config)
    && JSON.stringify(current.current.local) === JSON.stringify(taskSettings);
  const report = (error: unknown) => setNotice(formatMistaiError(error, MESSAGES_JA, "AI の設定を確認してください。"));
  const allowOrigin = async (baseUrl: string) => {
    const allowed = await requestAiOrigin(baseUrl);
    if (!allowed) setNotice("API への接続権限が許可されませんでした。");
    return allowed;
  };

  const save = async () => {
    const revision = settings?.updatedAt ?? "";
    const configSnapshot = structuredClone(draft), localSnapshot = structuredClone(local);
    setBusy(true); setNotice("");
    try {
      const ai = parseAiConfig(configSnapshot), aiLocal = parseAiLocalSettings(localSnapshot);
      const origins = [...new Set(ai.providers.filter(provider => provider.enabled !== false && normalizeAiBaseUrl(provider.baseUrl)
        && !settings?.providers.some(old => old.id === provider.id && old.baseUrl === provider.baseUrl && old.enabled !== false))
        .flatMap(provider => aiHttpsPermission(provider.baseUrl) ?? []))];
      // Start directly inside Save's user gesture, before awaiting dialogs.
      if (origins.length && !await chrome.permissions.request({ origins })) throw new Error("API への接続権限が許可されませんでした。");
      const targets = new Map<string, NonNullable<ReturnType<typeof resolveAiTarget>>>();
      for (const task of AI_TASKS.map(task => task.id as AiTaskId)) {
        const target = resolveAiTarget({ ai, aiLocal }, task);
        if (target) targets.set(JSON.stringify([aiTarget(target), target.apiKey]), target);
      }
      const approvals: string[] = [];
      const previousTargets = AI_TASKS.map(task => resolveAiTarget(savedConfiguration, task.id as AiTaskId));
      for (const target of targets.values()) {
        const key = aiTarget(target);
        const permission = target.mode === "http" ? aiHttpsPermission(target.baseUrl) : undefined;
        const allowed = !permission || await chrome.permissions.contains({ origins: [permission] });
        const previous = previousTargets.find(value => value && aiTarget(value) === key && (!target.apiKey || value.apiKey === target.apiKey));
        if (!approvedTargets.has(key) || !allowed || aiTargetRequiresApproval(previous, target)) {
          const accepted = await confirmAiUse(target, () => target.mode === "http" ? allowOrigin(target.baseUrl) : Promise.resolve(true));
          if (!accepted) return;
          approvals.push(key);
        }
        if (!unchanged(configSnapshot, localSnapshot, revision)) throw new Error("AI の設定が変更されました。現在の設定を確認して保存してください。");
      }
      await send({ type: "settings-update", settings: { ai, aiLocal }, aiApprovals: [...new Set(approvals)], aiRevision: revision }, "AI の設定を保存しました。");
    } catch (error) { report(error); }
    finally { setBusy(false); }
  };

  const fetchStatuses = useRef(new Map<string, { connection: string; status: ModelFetchStatus }>());
  const statusListeners = useMemo(() => new Set<() => void>(), []);
  const modelFetches = useRef(new Map<string, { connection: string; promise: Promise<void> }>());
  const loadModelsRef = useRef<(provider: LlmProviderV1) => Promise<void>>(async () => {});

  const loadModels = async (provider: LlmProviderV1): Promise<void> => {
    if (current.current.consentPending) return;
    const baseUrl = normalizeAiBaseUrl(provider.baseUrl);
    if (!baseUrl) {
      setNotice("HTTPS または localhost / 127.0.0.1 の API URL を入力してください。");
      return;
    }
    const connKey = providerConnectionKey(provider);
    const existingFetch = modelFetches.current.get(provider.id);
    if (existingFetch) {
      if (existingFetch.connection === connKey) return existingFetch.promise;
      return;
    }
    if (current.current.busy) return;
    const snapshotDraft = current.current.draft;
    const snapshot = JSON.stringify(snapshotDraft), revision = current.current.settings?.updatedAt ?? "";
    const previousStatus = fetchStatuses.current.get(provider.id);
    const setFetchStatus = (next?: ModelFetchStatus) => {
      if (next) fetchStatuses.current.set(provider.id, { connection: connKey, status: next });
      else fetchStatuses.current.delete(provider.id);
      statusListeners.forEach(cb => cb());
    };
    const task = (async () => {
      setBusy(true); setNotice(""); setFetchStatus({ phase: "fetching" });
      try {
        if (!await confirmAiModels(baseUrl, () => allowOrigin(baseUrl))) {
          setFetchStatus(previousStatus?.connection === connKey ? previousStatus.status : undefined);
          return;
        }
        if (current.current.consentPending || JSON.stringify(current.current.draft) !== snapshot || (current.current.settings?.updatedAt ?? "") !== revision) {
          throw new Error("AI の設定が変更されました。接続先を確認してください。");
        }
        const found = modelList(await chrome.runtime.sendMessage({ target: "background", type: "ai-models", baseUrl, apiKey: provider.apiKey, consent: true, aiRevision: revision }));
        if (!found?.length) throw new Error("モデルを取得できませんでした。接続先を確認してください。");
        if (JSON.stringify(current.current.draft) !== snapshot || (current.current.settings?.updatedAt ?? "") !== revision) {
          setFetchStatus(previousStatus?.connection === connKey ? previousStatus.status : undefined);
          return;
        }
        setDraft(previous => { const next = structuredClone(previous); patchProvider(next, provider.id, { models: found, modelsFetchedAt: new Date().toISOString() }); return next; });
        setFetchStatus({ phase: "ok" });
        setNotice(`${found.length} 件のモデルを取得しました。`);
      } catch (error) {
        const message = formatMistaiError(error, MESSAGES_JA, "AI の設定を確認してください。");
        setFetchStatus({ phase: "error", error: message });
        setNotice(message);
      } finally {
        modelFetches.current.delete(provider.id);
        setBusy(false);
      }
    })();
    modelFetches.current.set(provider.id, { connection: connKey, promise: task });
    return task;
  };
  loadModelsRef.current = loadModels;

  const addMistl = () => setDraft(previous => {
    const next = structuredClone(previous);
    if (!next.providers.some(provider => provider.baseUrl === MISTL_BASE_URL)) {
      const id = createProvider(next, "mistl (この端末)");
      patchProvider(next, id, { baseUrl: MISTL_BASE_URL });
    }
    return next;
  });
  const probeMistl = async () => {
    const snapshot = JSON.stringify(draft), revision = settings?.updatedAt ?? "";
    setBusy(true); setNotice("");
    try {
      if (!await confirmAiModels(MISTL_BASE_URL)) return;
      if (current.current.consentPending || JSON.stringify(current.current.draft) !== snapshot || (current.current.settings?.updatedAt ?? "") !== revision) throw new Error("AI の設定が変更されました。接続先を確認してください。");
      const models = modelList(await chrome.runtime.sendMessage({ target: "background", type: "ai-probe-mistl", consent: true, aiRevision: revision }));
      if (!models?.length) throw new Error("この端末の mistl を検出できませんでした。");
      if (JSON.stringify(current.current.draft) !== snapshot || (current.current.settings?.updatedAt ?? "") !== revision) return;
      setDraft(previous => {
        const next = structuredClone(previous);
        const id = next.providers.find(provider => provider.baseUrl === MISTL_BASE_URL)?.id ?? createProvider(next, "mistl (この端末)");
        patchProvider(next, id, { baseUrl: MISTL_BASE_URL, models, modelsFetchedAt: new Date().toISOString() });
        return next;
      });
      setNotice(`mistl を検出しました。${models.length} 件のモデルを取得しました。`);
    } catch (error) { report(error); }
    finally { setBusy(false); }
  };
  const addModel = (provider: LlmProviderV1, model: string, useDefault = false) => {
    if (!model.trim()) return;
    setDraft(previous => {
      const next = structuredClone(previous);
      patchProvider(next, provider.id, { models: [...new Set([...(provider.models ?? []), model.trim()])] });
      if (useDefault) setDefaultModel(next, { providerId: provider.id, model: model.trim() });
      return next;
    });
    setManual(previous => ({ ...previous, [provider.id]: "" }));
  };
  const getRoomStatus = (provider: LlmProviderV1) => {
    const roomId = roomIdFromBaseUrl(provider.baseUrl);
    const rooms = status?.rooms;
    return rooms && Object.hasOwn(rooms, roomId) ? rooms[roomId] : undefined;
  };
  const visibleConfig = useMemo(() => {
    const next = structuredClone(draft);
    for (const provider of next.providers) {
      if (!isNetworkProviderBaseUrl(provider.baseUrl)) continue;
      const roomId = roomIdFromBaseUrl(provider.baseUrl);
      const rooms = status?.rooms;
      const connection = rooms && Object.hasOwn(rooms, roomId) ? rooms[roomId] : undefined;
      const models = connection?.providers.flatMap(peer => peer.models) ?? [];
      provider.models = [...new Set([...(provider.models ?? []), ...models])];
    }
    return next;
  }, [draft, status]);
  const editConfig = (next: SharedLlmConfigV1) => {
    for (const provider of next.providers) {
      if (!isNetworkProviderBaseUrl(provider.baseUrl)) continue;
      const original = current.current.draft.providers.find(value => value.id === provider.id);
      if (original) provider.models = original.models;
    }
    setDraft(next);
  };
  const latestStore = useRef({ config: visibleConfig, propConfig: visibleConfig, onChange: editConfig });
  if (latestStore.current.propConfig !== visibleConfig) {
    latestStore.current.config = latestStore.current.propConfig = visibleConfig;
  }
  latestStore.current.onChange = editConfig;
  const storeListeners = useMemo(() => new Set<() => void>(), []);
  const configStore = useMemo<LlmConfigStore>(() => ({
    get: () => latestStore.current.config,
    set(value) {
      const next = { ...value, updatedAt: new Date().toISOString() };
      latestStore.current.config = next;
      latestStore.current.onChange(next);
      storeListeners.forEach(cb => cb());
    },
    subscribe(cb) { storeListeners.add(cb); return () => { storeListeners.delete(cb); }; },
  }), [storeListeners]);
  useLayoutEffect(() => { storeListeners.forEach(cb => cb()); }, [visibleConfig, storeListeners]);
  const catalog = useMemo<ModelCatalog>(() => ({
    store: configStore,
    async refresh(input) {
      if (typeof input !== "string" && "providers" in input) {
        await Promise.all(input.providers.map(item => this.refresh(item)));
        return;
      }
      const provider = typeof input === "string" ? configStore.get()?.providers.find(item => item.id === input) : input;
      if (!provider || provider.enabled === false || isNetworkProviderBaseUrl(provider.baseUrl)) return;
      await loadModelsRef.current(provider);
    },
    revalidate: async () => {},
    status(input) {
      const provider = typeof input === "string" ? configStore.get()?.providers.find(item => item.id === input) : input;
      if (!provider) return undefined;
      const entry = fetchStatuses.current.get(provider.id);
      return entry?.connection === providerConnectionKey(provider) ? entry.status : undefined;
    },
    subscribeStatus(cb) { statusListeners.add(cb); return () => { statusListeners.delete(cb); }; },
    cacheRoomModels() {},
  }), [configStore, statusListeners]);
  useEffect(() => () => releaseRoomConsumersForCatalog(catalog), [catalog]);
  return <section class="panel settings-panel ai-settings">
    <p id="ai-settings-availability" class="description">{consentPending ? <><a href="#settings/privacy">利用方法を選択</a>すると設定できます。</> : "接続とタスクを編集し、送信先を確認して保存してください。モデル一覧の取得は確認後に行います。"}</p>
    <fieldset class="ai-settings-controls" disabled={disabled} aria-describedby="ai-settings-availability">
      <LlmEnvironmentProvider store={configStore} catalog={catalog} fetchVoices={noFetchVoices} autoFetch={false}>
        <LlmSettings title="AI (任意)" locale="ja" tasks={AI_TASKS} localSettings={adapter} configStore={configStore} autoFetch={false} fetchVoices={noFetchVoices}
          sharingPanel={<>
            <p class="hint">モデル提供は未対応です。受信要求の費用上限・レート制限・停止処理を備えてから対応します。</p>
            <p class="hint">この拡張機能からモデルを提供する通信は開始されません。</p>
          </>}
          messages={{ settings: "AI の設定", "field-saved": "編集中", "settings-tab-connection": "接続", "settings-tab-sharing": "共有" }} extraSections={tab => <div class="ai-settings-extra">
            {tab === "connection" && <>
              <p class="description">API キーはこのブラウザーのプロファイル内に暗号化されずに保存されます。</p>
              {!draft.providers.some(provider => provider.baseUrl === MISTL_BASE_URL) && <button type="button" onClick={addMistl}>この端末の mistl を追加</button>}
              <button type="button" onClick={() => void probeMistl()}>この端末の mistl を検出</button>
              {draft.providers.filter(provider => provider.enabled !== false).map(provider => {
                const room = isNetworkProviderBaseUrl(provider.baseUrl);
                const connection = room ? getRoomStatus(provider) : undefined;
                const roomStatus = connection?.roomStatus === "online" ? `提供者 ${connection.providers.length} 件`
                  : connection?.roomStatus === "connecting" ? "ルームに接続中…" : connection?.roomStatus === "error" ? "ルームに接続できませんでした。" : "未接続";
                return <div class="ai-model-discovery" key={provider.id}>
                  <strong>{provider.label || "接続先"}</strong>
                  {room ? <span class="hint">{roomStatus}</span> : <button type="button" onClick={() => void loadModels(provider)}>モデル一覧を取得</button>}
                  <label>モデル名を追加<input maxLength={200} value={manual[provider.id] ?? ""} onInput={event => setManual(previous => ({ ...previous, [provider.id]: event.currentTarget.value }))} autoComplete="off" spellcheck={false} /></label>
                  <button type="button" disabled={!manual[provider.id]?.trim()} onClick={() => addModel(provider, manual[provider.id])}>候補に追加</button>
                  {room && <button type="button" onClick={() => addModel(provider, AI_ROOM_DEFAULT_MODEL, true)}>提供者にモデルを任せる</button>}
                </div>;
              })}
            </>}
            {tab === "tasks" && <>
              <label class="toggle-row">AI タグ付け<Switch label="AI タグ付け" checked={taggingEnabled} onChange={enabled => void send({ type: "settings-update", settings: { aiTaggingEnabled: enabled } })} /></label>
              <button type="button" disabled={!taggingEnabled || !canTag || status?.running} onClick={() => void send({ type: "ai-tag-now" }, "タグ付けを開始しました。")}>今すぐタグ付け</button>
            </>}
          </div>} />
      </LlmEnvironmentProvider>
      <div class="actions"><button type="button" class="filled" onClick={() => void save()}>AI の設定を保存</button></div>
    </fieldset>
    {settings?.providers.filter(provider => !!provider.apiKey).map(provider => <button type="button" key={provider.id} disabled={pending || busy} onClick={() => {
      const ai = structuredClone(settings);
      patchProvider(ai, provider.id, { apiKey: "" });
      void send({ type: "settings-update", settings: { ai }, aiRevision: settings.updatedAt }, "API キーを削除しました。");
    }}>{provider.label || "接続先"}の API キーを削除</button>)}
    <div role="status" aria-live="polite" class="description ai-status">
      {status?.running && <p>タグ付け中…</p>}
      {status?.lastSuccessAt && <p>最後の成功 {new Date(status.lastSuccessAt).toLocaleString("ja-JP")}</p>}
      {status?.lastFailureAt && <p>最後の失敗 {new Date(status.lastFailureAt).toLocaleString("ja-JP")}{status.error ? `・${status.error}` : ""}</p>}
      {notice && <p>{notice}</p>}
    </div>
  </section>;
}
