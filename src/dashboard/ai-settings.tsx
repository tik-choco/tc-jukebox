import { localizedMessage } from "../shared/localized-message";
import { MotionIcon, useCopyFeedback } from "../shared/motion-icon";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { LlmEnvironmentProvider, LlmSettings, Switch } from "@tik-choco/mistai/preact";
import type { LlmLocalSettings } from "@tik-choco/mistai/preact";
import { createProvider, emptyLlmConfig, isNetworkProviderBaseUrl, patchProvider, roomIdFromBaseUrl, setDefaultModel } from "@tik-choco/mistai/llm-config";
import type { LlmProviderV1, SharedLlmConfigV1 } from "@tik-choco/mistai/llm-config";
import { MistaiError, createModelCatalog, releaseRoomConsumersForCatalog } from "@tik-choco/mistai";
import type { MistaiErrorCode, ModelCatalog, ModelListFetcher } from "@tik-choco/mistai";
import { AI_ROOM_DEFAULT_MODEL, AI_TASKS, MISTL_BASE_URL, MISTL_DEFAULT_ALLOWED_ORIGINS, normalizeAiBaseUrl, resolveAiTarget } from "../shared/ai-config";
import { aiErrorFromCode, extensionOrigin, formatAiError, MISTL_ORIGIN_HELP_HREF, MISTL_ORIGIN_NOT_ALLOWED, MistlOriginNotAllowedError } from "../shared/ai-errors";
import { aiTarget, confirmAiModels } from "../shared/ai-consent";
import type { AiConsent } from "../shared/ai-consent";
import type { DashboardRequest } from "../shared/messages";
import type { LocalData } from "../shared/storage";
import { requestAiOrigin, useAiSettingsStore } from "./ai-settings-store";

export { requestAiOrigin } from "./ai-settings-store";

type Command<T = DashboardRequest> = T extends DashboardRequest ? Omit<T, "target"> : never;
const noFetchVoices = async (): Promise<string[]> => [];
type Props = {
  settings?: SharedLlmConfigV1;
  localSettings?: LlmLocalSettings;
  consentPending?: boolean;
  aiConsent?: AiConsent;
  taggingEnabled?: boolean;
  status: LocalData["aiStatus"];
  pending: boolean;
  send: (message: Command, success?: string) => Promise<boolean>;
  onSaved?: () => void;
  onCopied?: () => void;
};

function modelList(reply: unknown): string[] | undefined {
  if (!reply || typeof reply !== "object") return;
  const result = reply as { ok?: unknown; models?: unknown };
  if (result.ok !== true || !Array.isArray(result.models)) return;
  return result.models.filter((model): model is string => typeof model === "string" && model.length > 0 && model.length <= 200).slice(0, 1000);
}

function modelFetchError(code: MistaiErrorCode): MistaiError {
  // The catalog stores the error's message for its status component.
  return new MistaiError(code, formatAiError(aiErrorFromCode(code)));
}

async function requestModelList(message: Extract<Command, { type: "ai-models" | "ai-probe-mistl" }>): Promise<string[]> {
  let reply: unknown;
  try { reply = await chrome.runtime.sendMessage({ target: "background", ...message }); }
  catch { throw modelFetchError("UPSTREAM_REQUEST_FAILED"); }
  const found = modelList(reply);
  if (!found) {
    const error = reply && typeof reply === "object" && "code" in reply ? aiErrorFromCode(reply.code) : undefined;
    if (error instanceof MistaiError) throw modelFetchError(error.code);
    if (error) throw error;
    throw modelFetchError("UPSTREAM_BAD_RESPONSE");
  }
  return found;
}

export function AiSettingsPanel({ settings, localSettings, taggingEnabled = true, status, pending, send, onSaved, onCopied, consentPending = true, aiConsent }: Props) {
  const [manual, setManual] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [saveNotice, setSaveNotice] = useState("");
  const [originFailure, setOriginFailure] = useState(false);
  const modelOriginFailure = useRef(false);
  const [helpRequest, setHelpRequest] = useState(0);
  const originCopy = useCopyFeedback();
  const commandCopy = useCopyFeedback();
  const origin = extensionOrigin();
  // Mirrors mistl docs/ai-config.md: `set` replaces the whole array, so the example keeps mistl's two built-in web origins.
  const originCommand = `mistl config set ai.api_allowed_origins '${JSON.stringify([...MISTL_DEFAULT_ALLOWED_ORIGINS, origin])}'`;
  const current = useRef({ consentPending, busy: false });
  current.current.consentPending = consentPending;
  const { configStore, adapter, view, get, saving, editConfig } = useAiSettingsStore({ settings, localSettings, aiConsent, consentPending, status, onSaved, setNotice: setSaveNotice });
  const disabled = pending || busy || consentPending;
  const approvedTargets = new Set([aiConsent?.target, ...(aiConsent?.targets ?? [])]);
  const savedConfiguration = { ai: settings ?? emptyLlmConfig(), aiLocal: localSettings };
  const canTag = (["tagging", "name"] as const).some(task => {
    const target = resolveAiTarget(savedConfiguration, task);
    return target && approvedTargets.has(aiTarget(target));
  });
  const unchanged = (snapshot: ReturnType<typeof get>) => !current.current.consentPending && get() === snapshot;
  const report = (error: unknown) => {
    setOriginFailure(error instanceof MistlOriginNotAllowedError);
    setNotice(error instanceof MistaiError || error instanceof MistlOriginNotAllowedError
      ? formatAiError(error) : error instanceof Error ? error.message : localizedMessage("aiErrorCheckSettings"));
  };
  const copy = async (text: string, showCopied: () => void) => {
    try { await navigator.clipboard.writeText(text); showCopied(); onCopied?.(); }
    catch { setOriginFailure(false); setNotice("コピーできませんでした。文字列を選択してコピーしてください。"); }
  };
  const allowOrigin = async (baseUrl: string) => {
    const allowed = await requestAiOrigin(baseUrl);
    if (!allowed) setNotice("API への接続権限が許可されませんでした。");
    return allowed;
  };

  const fetchModelsRef = useRef<ModelListFetcher>(async () => []);
  const loadModelsRef = useRef<(provider: LlmProviderV1, options?: { force?: boolean }) => Promise<void>>(async () => {});
  const modelCatalog = useMemo(() => createModelCatalog({
    store: configStore,
    fetchModels: (provider, options) => fetchModelsRef.current(provider, options),
  }), [configStore]);
  fetchModelsRef.current = async (provider, { signal }) => {
    const snapshot = get();
    signal.throwIfAborted();
    if (current.current.consentPending) throw new Error("AI の接続先を確認してください。");
    let found: string[];
    try {
      found = await requestModelList({
        type: "ai-models", baseUrl: provider.baseUrl, apiKey: provider.apiKey,
        consent: true, aiRevision: snapshot.ai.updatedAt,
      });
    } catch (error) {
      if (error instanceof MistlOriginNotAllowedError) {
        modelOriginFailure.current = true;
        throw new Error(formatAiError(error));
      }
      throw error;
    }
    signal.throwIfAborted();
    if (!unchanged(snapshot)) throw new Error("AI の設定が変更されました。接続先を確認してください。");
    if (!found.length) throw modelFetchError("UPSTREAM_BAD_RESPONSE");
    return found;
  };
  const loadModels = async (provider: LlmProviderV1, options: { force?: boolean } = { force: true }): Promise<void> => {
    if (current.current.consentPending || isNetworkProviderBaseUrl(provider.baseUrl) || provider.enabled === false) return;
    const baseUrl = normalizeAiBaseUrl(provider.baseUrl);
    if (!baseUrl) {
      setNotice("HTTPS または localhost / 127.0.0.1 の API URL を入力してください。");
      return;
    }
    if (current.current.busy || saving()) return;
    const snapshot = get();
    modelOriginFailure.current = false;
    current.current.busy = true;
    setBusy(true); setNotice(""); setOriginFailure(false);
    try {
      if (!await confirmAiModels(baseUrl, () => allowOrigin(baseUrl))) return;
      if (!unchanged(snapshot)) throw new Error("AI の設定が変更されました。接続先を確認してください。");
      await modelCatalog.refresh(provider, options);
      const latestProvider = configStore.get()?.providers.find(item => item.id === provider.id);
      if (current.current.consentPending || !latestProvider || latestProvider.baseUrl !== provider.baseUrl || latestProvider.apiKey !== provider.apiKey || latestProvider.enabled === false) return;
      const result = modelCatalog.status(provider);
      if (result?.phase === "error") {
        setNotice(result.error ?? "モデルを取得できませんでした。接続先を確認してください。");
        setOriginFailure(modelOriginFailure.current);
      }
      else if (result?.phase === "ok") setNotice(`${latestProvider.models?.length ?? 0} 件のモデルを取得しました。`);
    } catch (error) { report(error); }
    finally { current.current.busy = false; setBusy(false); }
  };
  loadModelsRef.current = loadModels;

  const addMistl = () => editConfig(next => {
    if (!next.providers.some(provider => provider.baseUrl === MISTL_BASE_URL)) {
      const id = createProvider(next, "mistl (この端末)");
      patchProvider(next, id, { baseUrl: MISTL_BASE_URL });
    }
  });
  const probeMistl = async () => {
    if (current.current.busy || saving()) return;
    const snapshot = get(), revision = snapshot.ai.updatedAt;
    current.current.busy = true;
    setBusy(true); setNotice(""); setOriginFailure(false);
    try {
      if (!await confirmAiModels(MISTL_BASE_URL)) return;
      if (!unchanged(snapshot)) throw new Error("AI の設定が変更されました。接続先を確認してください。");
      const models = await requestModelList({ type: "ai-probe-mistl", consent: true, aiRevision: revision });
      if (!models.length) throw new Error("この端末の mistl を検出できませんでした。");
      if (!unchanged(snapshot)) return;
      editConfig(next => {
        const id = next.providers.find(provider => provider.baseUrl === MISTL_BASE_URL)?.id ?? createProvider(next, "mistl (この端末)");
        patchProvider(next, id, { baseUrl: MISTL_BASE_URL, models, modelsFetchedAt: new Date().toISOString() });
      });
      setNotice(`mistl を検出しました。${models.length} 件のモデルを取得しました。`);
    } catch (error) { report(error); }
    finally { current.current.busy = false; setBusy(false); }
  };
  const addModel = (provider: LlmProviderV1, model: string, useDefault = false) => {
    if (!model.trim()) return;
    editConfig(next => {
      const stored = next.providers.find(item => item.id === provider.id);
      patchProvider(next, provider.id, { models: [...new Set([...(stored?.models ?? []), model.trim()])] });
      if (useDefault) setDefaultModel(next, { providerId: provider.id, model: model.trim() });
    });
    setManual(previous => ({ ...previous, [provider.id]: "" }));
  };
  const getRoomStatus = (provider: LlmProviderV1) => {
    const roomId = roomIdFromBaseUrl(provider.baseUrl);
    const rooms = status?.rooms;
    return rooms && Object.hasOwn(rooms, roomId) ? rooms[roomId] : undefined;
  };
  const compositionRef = view.aiLocal.tasks.composition?.ref;
  const compositionModels = (configStore.get()?.providers ?? []).filter(provider => provider.enabled !== false).flatMap(provider => {
    const saved = compositionRef?.providerId === provider.id ? [compositionRef.model] : [];
    return [...new Set([...(provider.models ?? []), ...saved])].filter(model => {
      const kind = modelCatalog.getModelInfo(provider, model)?.kind;
      return kind === "music" || !kind && !isNetworkProviderBaseUrl(provider.baseUrl) || saved.includes(model);
    }).map(model => ({ provider, model, metered: modelCatalog.getModelInfo(provider, model)?.metered === true }));
  });
  // Room discovery belongs to offscreen. Every HTTP refresh requires the host's consent flow.
  const catalog = useMemo<ModelCatalog>(() => ({
    ...modelCatalog,
    async refresh(input, options = {}) {
      if (typeof input !== "string" && "providers" in input) return;
      const provider = configStore.get()?.providers.find(item => item.id === (typeof input === "string" ? input : input.id));
      if (provider) await loadModelsRef.current(provider, options);
    },
    revalidate: async () => {},
    cacheRoomModels() {},
  }), [configStore, modelCatalog]);
  useEffect(() => () => releaseRoomConsumersForCatalog(catalog), [catalog]);
  useEffect(() => {
    const openHelp = () => { if (location.hash === MISTL_ORIGIN_HELP_HREF) setHelpRequest(value => value + 1); };
    openHelp();
    window.addEventListener("hashchange", openHelp);
    return () => window.removeEventListener("hashchange", openHelp);
  }, []);
  useEffect(() => {
    if (helpRequest) document.getElementById("mistl-origin")?.focus();
  }, [helpRequest]);
  const reopenOriginHelp = (event: MouseEvent) => {
    if (location.hash !== MISTL_ORIGIN_HELP_HREF) return;
    event.preventDefault();
    setHelpRequest(value => value + 1);
  };
  return <section class="panel settings-panel ai-settings">
    <p id="ai-settings-availability" class="description">{consentPending ? <><a href="#settings/privacy">利用方法を選択</a>すると設定できます。</> : "変更はそのつど保存されます。新しい送信先への送信とモデル一覧の取得は事前に確認します。"}</p>
    <fieldset class="ai-settings-controls" disabled={disabled} aria-describedby="ai-settings-availability">
      <LlmEnvironmentProvider store={configStore} catalog={catalog} fetchVoices={noFetchVoices} autoFetch={false}>
        <LlmSettings key={helpRequest} initialTab="connection" title="AI (任意)" locale="ja" tasks={AI_TASKS.filter(task => task.id !== "composition")} localSettings={adapter} configStore={configStore} autoFetch={false} fetchVoices={noFetchVoices}
          sharingPanel={<>
            <p class="hint">モデル提供は未対応です。受信要求の費用上限・レート制限・停止処理を備えてから対応します。</p>
            <p class="hint">この拡張機能からモデルを提供する通信は開始されません。</p>
          </>}
          messages={{ settings: "AI の設定", "field-saved": "編集中", "settings-tab-connection": "接続", "settings-tab-sharing": "共有" }} extraSections={tab => <div class="ai-settings-extra">
            {tab === "connection" && <>
              <p class="description">API キーはこのブラウザーのプロファイル内に暗号化されずに保存されます。</p>
              {!view.ai.providers.some(provider => provider.baseUrl === MISTL_BASE_URL) && <button type="button" onClick={addMistl}>この端末の mistl を追加</button>}
              <button type="button" disabled={saving()} onClick={() => void probeMistl()}>この端末の mistl を検出</button>
              <section id="mistl-origin" tabIndex={-1} aria-label="mistl のオリジン許可">
                <h3>mistl のオリジン許可</h3>
                <p class="hint">mistl v0.3.0-beta.17 以降で、この拡張機能のオリジンを許可してください。</p>
                <p class="description"><code>{origin}</code> <button class="icon-label motion-press" type="button" onClick={() => void copy(origin, originCopy.show)}><MotionIcon icon={originCopy.icon} />オリジンをコピー</button></p>
                <p class="description"><code>{originCommand}</code> <button class="icon-label motion-press" type="button" onClick={() => void copy(originCommand, commandCopy.show)}><MotionIcon icon={commandCopy.icon} />コマンドをコピー</button></p>
                <p class="hint">先に <code>mistl config get ai.api_allowed_origins</code> で今の値を確かめ、残したい値と合わせて設定してください（set は全体を置き換えます）。</p>
              </section>
              {view.ai.providers.filter(provider => provider.enabled !== false).map(provider => {
                const room = isNetworkProviderBaseUrl(provider.baseUrl);
                const connection = room ? getRoomStatus(provider) : undefined;
                const roomStatus = connection?.roomStatus === "online" ? `提供者 ${connection.providers.length} 件`
                  : connection?.roomStatus === "connecting" ? "ルームに接続中…" : connection?.roomStatus === "error" ? "ルームに接続できませんでした。" : "未接続";
                return <div class="ai-model-discovery" key={provider.id}>
                  <strong>{provider.label || "接続先"}</strong>
                  {room ? <span class="hint">{roomStatus}</span> : <button type="button" disabled={saving()} onClick={() => void loadModels(provider)}>モデル一覧を取得</button>}
                  <label>モデル名を追加<input maxLength={200} value={manual[provider.id] ?? ""} onInput={event => setManual(previous => ({ ...previous, [provider.id]: event.currentTarget.value }))} autoComplete="off" spellcheck={false} /></label>
                  <button type="button" disabled={!manual[provider.id]?.trim()} onClick={() => addModel(provider, manual[provider.id])}>候補に追加</button>
                  {room && <button type="button" onClick={() => addModel(provider, AI_ROOM_DEFAULT_MODEL, true)}>提供者にモデルを任せる</button>}
                </div>;
              })}
            </>}
            {tab === "tasks" && <>
              <label>AI 作曲<select aria-label="AI 作曲のモデル" value={compositionRef ? JSON.stringify({ providerId: compositionRef.providerId, model: compositionRef.model }) : ""} onChange={event => {
                const local = structuredClone(view.aiLocal);
                const ref = compositionModels.find(({ provider, model }) => JSON.stringify({ providerId: provider.id, model }) === event.currentTarget.value);
                local.tasks.composition = { reasoningEffort: local.tasks.composition?.reasoningEffort ?? "none",
                  ...(ref ? { ref: { providerId: ref.provider.id, model: ref.model } } : {}) };
                adapter.set(local);
              }}>
                <option value="">既定のモデルを使用</option>
                {compositionModels.map(({ provider, model, metered }) => <option key={JSON.stringify([provider.id, model])} value={JSON.stringify({ providerId: provider.id, model })}>
                  {provider.label || "接続先"} · {model}{metered ? " · 従量課金" : ""}
                </option>)}
              </select></label>
              <label class="toggle-row">AI タグ付け<Switch label="AI タグ付け" checked={taggingEnabled} onChange={enabled => void send({ type: "settings-update", settings: { aiTaggingEnabled: enabled } })} /></label>
              <button type="button" disabled={!taggingEnabled || !canTag || status?.running || status?.tagging?.state === "running"} onClick={() => void send({ type: "ai-tag-now" })}>今すぐタグ付け</button>
            </>}
          </div>} />
      </LlmEnvironmentProvider>
    </fieldset>
    {view.ai.providers.filter(provider => !!provider.apiKey).map(provider => <button type="button" key={provider.id} disabled={pending || busy} onClick={() => {
      editConfig(ai => patchProvider(ai, provider.id, { apiKey: "" }), true);
    }}>{provider.label || "接続先"}の API キーを削除</button>)}
    <div role="status" aria-live="polite" class="description ai-status">
      {status?.tagging && <p>{status.tagging.state === "running" ? "タグ付け中…"
        : status.tagging.state === "empty" ? "タグ付けする曲はありません。"
        : status.tagging.state === "completed" ? "タグ付けが完了しました。"
        : status.tagging.state === "failed" ? "タグ付けに失敗しました。" : "タグ付けを中止しました。"}
        {` 対象 ${status.tagging.total} 件・処理済み ${status.tagging.processed} 件`}</p>}
      {status?.running && !status.tagging && <p>AI 処理中…</p>}
      {status?.lastSuccessAt && <p>最後の成功 {new Date(status.lastSuccessAt).toLocaleString("ja-JP")}</p>}
      {status?.lastFailureAt && <p>最後の失敗 {new Date(status.lastFailureAt).toLocaleString("ja-JP")}{status.error ? `・${formatAiError(aiErrorFromCode(status.errorCode), status.error)}` : ""}{status.errorCode === MISTL_ORIGIN_NOT_ALLOWED && <> <a href={MISTL_ORIGIN_HELP_HREF} onClick={reopenOriginHelp}>{localizedMessage("aiErrorOriginHelp")}</a></>}</p>}
      {notice && <p>{notice}{originFailure && <> <a href={MISTL_ORIGIN_HELP_HREF} onClick={reopenOriginHelp}>{localizedMessage("aiErrorOriginHelp")}</a></>}</p>}
      {saveNotice && <p>{saveNotice}</p>}
    </div>
  </section>;
}
