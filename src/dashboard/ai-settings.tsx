import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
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
      ? formatAiError(error) : error instanceof Error ? error.message : t("aiErrorCheckSettings"));
  };
  const copy = async (text: string, showCopied: () => void) => {
    try { await navigator.clipboard.writeText(text); showCopied(); onCopied?.(); }
    catch { setOriginFailure(false); setNotice(t("aiSettingsCouldNotCopySelectTheTextAndCopy")); }
  };
  const allowOrigin = async (baseUrl: string) => {
    const allowed = await requestAiOrigin(baseUrl);
    if (!allowed) setNotice(t("aiSettingsStorePermissionToConnectToTheAPIWasDenied"));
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
    if (current.current.consentPending) throw new Error(t("aiSettingsCheckTheAIEndpoint"));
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
    if (!unchanged(snapshot)) throw new Error(t("aiSettingsAISettingsChangedCheckTheEndpoint"));
    if (!found.length) throw modelFetchError("UPSTREAM_BAD_RESPONSE");
    return found;
  };
  const loadModels = async (provider: LlmProviderV1, options: { force?: boolean } = { force: true }): Promise<void> => {
    if (current.current.consentPending || isNetworkProviderBaseUrl(provider.baseUrl) || provider.enabled === false) return;
    const baseUrl = normalizeAiBaseUrl(provider.baseUrl);
    if (!baseUrl) {
      setNotice(t("aiSettingsEnterAnHTTPSAPIURLOrOneOn"));
      return;
    }
    if (current.current.busy || saving()) return;
    const snapshot = get();
    modelOriginFailure.current = false;
    current.current.busy = true;
    setBusy(true); setNotice(""); setOriginFailure(false);
    try {
      if (!await confirmAiModels(baseUrl, () => allowOrigin(baseUrl))) return;
      if (!unchanged(snapshot)) throw new Error(t("aiSettingsAISettingsChangedCheckTheEndpoint"));
      await modelCatalog.refresh(provider, options);
      const latestProvider = configStore.get()?.providers.find(item => item.id === provider.id);
      if (current.current.consentPending || !latestProvider || latestProvider.baseUrl !== provider.baseUrl || latestProvider.apiKey !== provider.apiKey || latestProvider.enabled === false) return;
      const result = modelCatalog.status(provider);
      if (result?.phase === "error") {
        setNotice(result.error ?? t("aiSettingsCouldNotFetchModelsCheckTheEndpoint"));
        setOriginFailure(modelOriginFailure.current);
      }
      else if (result?.phase === "ok") setNotice(t("aiSettingsFetched1Models", latestProvider.models?.length ?? 0));
    } catch (error) { report(error); }
    finally { current.current.busy = false; setBusy(false); }
  };
  loadModelsRef.current = loadModels;

  const addMistl = () => editConfig(next => {
    if (!next.providers.some(provider => provider.baseUrl === MISTL_BASE_URL)) {
      const id = createProvider(next, t("aiSettingsMistlThisDevice"));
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
      if (!unchanged(snapshot)) throw new Error(t("aiSettingsAISettingsChangedCheckTheEndpoint"));
      const models = await requestModelList({ type: "ai-probe-mistl", consent: true, aiRevision: revision });
      if (!models.length) throw new Error(t("aiSettingsCouldNotDetectMistlOnThisDevice"));
      if (!unchanged(snapshot)) return;
      editConfig(next => {
        const id = next.providers.find(provider => provider.baseUrl === MISTL_BASE_URL)?.id ?? createProvider(next, t("aiSettingsMistlThisDevice"));
        patchProvider(next, id, { baseUrl: MISTL_BASE_URL, models, modelsFetchedAt: new Date().toISOString() });
      });
      setNotice(t("aiSettingsDetectedMistlAndFetched1Models", models.length));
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
    <p id="ai-settings-availability" class="description">{consentPending ? <><a href="#settings/privacy">{t("aiSettingsChooseHowToUseTheExtension")}</a>{t("aiSettingsToConfigureTheseSettings")}</> : t("aiSettingsChangesAreSavedAsYouMakeThemSending")}</p>
    <fieldset class="ai-settings-controls" disabled={disabled} aria-describedby="ai-settings-availability">
      <LlmEnvironmentProvider store={configStore} catalog={catalog} fetchVoices={noFetchVoices} autoFetch={false}>
        <LlmSettings key={helpRequest} initialTab="connection" title={t("aiSettingsAIOptional")} locale={localizedLanguage()} tasks={AI_TASKS.filter(task => task.id !== "composition")} localSettings={adapter} configStore={configStore} autoFetch={false} fetchVoices={noFetchVoices}
          sharingPanel={<>
            <p class="hint">{t("aiSettingsModelHostingIsCurrentlyUnavailableItRequiresSpending")}</p>
            <p class="hint">{t("aiSettingsThisExtensionDoesNotStartConnectionsToHost")}</p>
          </>}
          messages={{ settings: t("aiSettingsAISettings"), "field-saved": t("aiSettingsEditing"), "settings-tab-connection": t("aiSettingsConnection"), "settings-tab-sharing": t("aiSettingsSharing") }} extraSections={tab => <div class="ai-settings-extra">
            {tab === "connection" && <>
              <p class="description">{t("aiSettingsAPIKeysAreStoredUnencryptedInThisBrowser")}</p>
              {!view.ai.providers.some(provider => provider.baseUrl === MISTL_BASE_URL) && <button type="button" onClick={addMistl}>{t("aiSettingsAddMistlOnThisDevice")}</button>}
              <button type="button" disabled={saving()} onClick={() => void probeMistl()}>{t("aiSettingsDetectMistlOnThisDevice")}</button>
              <section id="mistl-origin" tabIndex={-1} aria-label={t("aiSettingsAllowTheExtensionOriginInMistl")}>
                <h3>{t("aiSettingsAllowTheExtensionOriginInMistl")}</h3>
                <p class="hint">{t("aiSettingsAllowThisExtensionSOriginInMistlV0")}</p>
                <p class="description"><code>{origin}</code> <button class="icon-label motion-press" type="button" onClick={() => void copy(origin, originCopy.show)}><MotionIcon icon={originCopy.icon} />{t("aiSettingsCopyOrigin")}</button></p>
                <p class="description"><code>{originCommand}</code> <button class="icon-label motion-press" type="button" onClick={() => void copy(originCommand, commandCopy.show)}><MotionIcon icon={commandCopy.icon} />{t("aiSettingsCopyCommand")}</button></p>
                <p class="hint">{t("aiSettingsFirstUse")}<code>mistl config get ai.api_allowed_origins</code>{t("aiSettingsToCheckTheCurrentValuesThenIncludeAny")}</p>
              </section>
              {view.ai.providers.filter(provider => provider.enabled !== false).map(provider => {
                const room = isNetworkProviderBaseUrl(provider.baseUrl);
                const connection = room ? getRoomStatus(provider) : undefined;
                const roomStatus = connection?.roomStatus === "online" ? t("aiSettings1Providers", connection.providers.length)
                  : connection?.roomStatus === "connecting" ? t("aiSettingsConnectingToRoom") : connection?.roomStatus === "error" ? t("aiSettingsCouldNotConnectToTheRoom") : t("aiSettingsDisconnected");
                return <div class="ai-model-discovery" key={provider.id}>
                  <strong>{provider.label || t("aiSettingsStoreEndpoint")}</strong>
                  {room ? <span class="hint">{roomStatus}</span> : <button type="button" disabled={saving()} onClick={() => void loadModels(provider)}>{t("aiSettingsFetchModelList")}</button>}
                  <label>{t("aiSettingsAddModelName")}<input maxLength={200} value={manual[provider.id] ?? ""} onInput={event => setManual(previous => ({ ...previous, [provider.id]: event.currentTarget.value }))} autoComplete="off" spellcheck={false} /></label>
                  <button type="button" disabled={!manual[provider.id]?.trim()} onClick={() => addModel(provider, manual[provider.id])}>{t("aiSettingsAddToOptions")}</button>
                  {room && <button type="button" onClick={() => addModel(provider, AI_ROOM_DEFAULT_MODEL, true)}>{t("aiSettingsLetTheProviderChooseTheModel")}</button>}
                </div>;
              })}
            </>}
            {tab === "tasks" && <>
              <label>{t("aiSettingsAIComposition")}<select aria-label={t("aiSettingsAICompositionModel")} value={compositionRef ? JSON.stringify({ providerId: compositionRef.providerId, model: compositionRef.model }) : ""} onChange={event => {
                const local = structuredClone(view.aiLocal);
                const ref = compositionModels.find(({ provider, model }) => JSON.stringify({ providerId: provider.id, model }) === event.currentTarget.value);
                local.tasks.composition = { reasoningEffort: local.tasks.composition?.reasoningEffort ?? "none",
                  ...(ref ? { ref: { providerId: ref.provider.id, model: ref.model } } : {}) };
                adapter.set(local);
              }}>
                <option value="">{t("aiSettingsUseTheDefaultModel")}</option>
                {compositionModels.map(({ provider, model, metered }) => <option key={JSON.stringify([provider.id, model])} value={JSON.stringify({ providerId: provider.id, model })}>
                  {provider.label || t("aiSettingsStoreEndpoint")} · {model}{metered ? t("aiSettingsUsageBasedBilling") : ""}
                </option>)}
              </select></label>
              <label class="toggle-row">{t("aiSettingsAITagging")}<Switch label={t("aiSettingsAITagging")} checked={taggingEnabled} onChange={enabled => void send({ type: "settings-update", settings: { aiTaggingEnabled: enabled } })} /></label>
              <button type="button" disabled={!taggingEnabled || !canTag || status?.running || status?.tagging?.state === "running"} onClick={() => void send({ type: "ai-tag-now" })}>{t("aiSettingsTagNow")}</button>
            </>}
          </div>} />
      </LlmEnvironmentProvider>
    </fieldset>
    {view.ai.providers.filter(provider => !!provider.apiKey).map(provider => <button type="button" key={provider.id} disabled={pending || busy} onClick={() => {
      editConfig(ai => patchProvider(ai, provider.id, { apiKey: "" }), true);
    }}>{t("aiSettingsRemoveAPIKey", provider.label || t("aiSettingsStoreEndpoint"))}</button>)}
    <div role="status" aria-live="polite" class="description ai-status">
      {status?.tagging && <p>{status.tagging.state === "running" ? t("aiSettingsTagging")
        : status.tagging.state === "empty" ? t("aiSettingsNoTracksToTag")
        : status.tagging.state === "completed" ? t("aiSettingsTaggingComplete")
        : status.tagging.state === "failed" ? t("aiSettingsTaggingFailed") : t("aiSettingsTaggingCanceled")}
        {t("aiSettings2Of1Processed", status.tagging.total, status.tagging.processed)}</p>}
      {status?.running && !status.tagging && <p>{t("aiSettingsAIIsProcessing")}</p>}
      {status?.lastSuccessAt && <p>{t("aiSettingsLastSuccess")}{new Date(status.lastSuccessAt).toLocaleString(localizedLanguage())}</p>}
      {status?.lastFailureAt && <p>{t("aiSettingsLastFailure")}{new Date(status.lastFailureAt).toLocaleString(localizedLanguage())}{status.error ? t("aiSettings1", formatAiError(aiErrorFromCode(status.errorCode), status.error)) : ""}{status.errorCode === MISTL_ORIGIN_NOT_ALLOWED && <> <a href={MISTL_ORIGIN_HELP_HREF} onClick={reopenOriginHelp}>{t("aiErrorOriginHelp")}</a></>}</p>}
      {notice && <p>{notice}{originFailure && <> <a href={MISTL_ORIGIN_HELP_HREF} onClick={reopenOriginHelp}>{t("aiErrorOriginHelp")}</a></>}</p>}
      {saveNotice && <p>{saveNotice}</p>}
    </div>
  </section>;
}
