import { localizedError, localizedMessage as t } from "./localized-message";
import { JUKEBOX_ROOM_ID } from "../core/constants";
import {
  createProvider, createRoomProvider, emptyLlmConfig, isModelRef, isNetworkProviderBaseUrl,
  migrateSharedLlmConfig, normalizeModelInfo, patchProvider, resolveModel, roomIdFromBaseUrl, setDefaultModel,
} from "@tik-choco/mistai/llm-config";
import type { SharedLlmConfigV1 } from "@tik-choco/mistai/llm-config";
import type { LlmLocalSettings, LlmSettingsTask, ReasoningEffort } from "@tik-choco/mistai/preact";
import type { AiErrorCode } from "./ai-errors";

/** mistl (tik-choco の AI Network クライアント) が既定で待ち受ける OpenAI 互換 API。検出は設定画面を開いたときだけ行う。 */
export const MISTL_BASE_URL = "http://127.0.0.1:6478/v1";

/** mistl's built-in ai.api_allowed_origins (config.rs DEFAULT_API_ALLOWED_ORIGINS); kept in the setup example because `config set` replaces the array. */
export const MISTL_DEFAULT_ALLOWED_ORIGINS = ["https://tik-choco.github.io", "https://app.tik-choco.com"] as const;

export interface AiSettings {
  mode: "none" | "room" | "http";
  roomId: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  reasoningEffort?: ReasoningEffort;
}

/** A resolved request destination. The old persisted transport shape is migration input only. */
export type AiTarget = AiSettings & { mode: "room" | "http" };
export type AiTaskId = "tagging" | "mix" | "composition" | "name" | "playlist" | "lyrics";
const AI_REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export const AI_TASKS: LlmSettingsTask[] = [
  { id: "tagging", label: t("aiConfigTagging"), reasoning: true },
  { id: "mix", label: t("aiConfigMixTrackSelection"), reasoning: true },
  { id: "composition", label: t("aiSettingsAIComposition"), tip: t("aiConfigGenerateMusicUsingThePromptYouReview") },
  { id: "name", label: t("aiConfigTrackTitleSuggestions"), reasoning: true },
  { id: "playlist", label: t("aiConfigTextPlaylist"), tip: t("aiConfigTextPlaylistTip"), reasoning: true },
  { id: "lyrics", label: t("aiConfigLyricsTranslation"), tip: t("aiConfigLyricsTranslationTip"), reasoning: true },
];

/** Stored only for a migrated room whose provider chooses the model. Never sent as a model ID. */
export const AI_ROOM_DEFAULT_MODEL = "network-auto";

export function emptyAiLocalSettings(): LlmLocalSettings {
  return { tasks: {}, roomProvide: {}, recentModels: [] };
}

export interface AiConfiguration {
  ai: SharedLlmConfigV1 | AiSettings;
  aiLocal?: LlmLocalSettings;
}

export function resolveAiTarget(settings: AiConfiguration, taskId?: AiTaskId): AiTarget | undefined {
  // Old in-memory callers are also accepted while persisted data is upgraded once.
  if ("mode" in settings.ai) {
    const legacy = parseAiSettings(settings.ai);
    return legacy.mode === "none" ? undefined : { ...legacy, mode: legacy.mode };
  }
  const task = taskId ? settings.aiLocal?.tasks[taskId] : undefined;
  const target = resolveModel(settings.ai, task?.ref);
  if (!target) return;
  const room = isNetworkProviderBaseUrl(target.baseUrl);
  const roomId = room ? parseAiRoomId(roomIdFromBaseUrl(target.baseUrl)) : "";
  const baseUrl = room ? MISTL_BASE_URL : normalizeAiBaseUrl(target.baseUrl);
  if (!baseUrl) return;
  return {
    mode: room ? "room" : "http", roomId, baseUrl,
    model: room && target.model === AI_ROOM_DEFAULT_MODEL ? "" : target.model,
    apiKey: room ? "" : target.apiKey,
    ...(task ? { reasoningEffort: task.reasoningEffort } : {}),
  };
}

export function parseAiRoomId(value: unknown): string {
  const roomId = typeof value === "string" ? value.trim() : "";
  if (!roomId || roomId.length > 128 || roomId === JUKEBOX_ROOM_ID || /[\s\x00-\x1f\x7f]/.test(roomId)) {
    throw localizedError("aiConfigEnterARoomIDDedicatedToAI");
  }
  return roomId;
}

export function parseAiConfig(value: unknown): SharedLlmConfigV1 {
  if (!value || typeof value !== "object") throw localizedError("aiConfigCheckTheAIConfigurationFormat");
  const input = value as SharedLlmConfigV1;
  if (input.v !== 1 || !Array.isArray(input.providers) || typeof input.updatedAt !== "string") {
    throw localizedError("aiConfigCheckTheAIConfigurationFormat");
  }
  const config = emptyLlmConfig();
  const ids = new Set<string>();
  for (const provider of input.providers) {
    if (!provider || typeof provider.id !== "string" || !provider.id || ids.has(provider.id)
      || typeof provider.label !== "string" || typeof provider.baseUrl !== "string" || typeof provider.apiKey !== "string"
      || provider.enabled !== undefined && typeof provider.enabled !== "boolean"
      || provider.models !== undefined && (!Array.isArray(provider.models) || provider.models.some(model => typeof model !== "string" || model.length > 200 || /[\x00-\x1f\x7f]/.test(model)))
      || provider.modelsFetchedAt !== undefined && typeof provider.modelsFetchedAt !== "string") {
      throw localizedError("aiConfigCheckTheAIConnectionSettings");
    }
    ids.add(provider.id);
    const room = isNetworkProviderBaseUrl(provider.baseUrl);
    const baseUrl = room ? `mist-network://${parseAiRoomId(roomIdFromBaseUrl(provider.baseUrl))}`
      : provider.baseUrl.trim() ? normalizeAiBaseUrl(provider.baseUrl) : "";
    if (baseUrl === undefined) throw localizedError("aiConfigCheckTheAIAPIURL");
    const { apiKey } = parseAiSettings({ mode: "none", apiKey: provider.apiKey });
    const modelInfo = normalizeModelInfo(provider.modelInfo, provider.models);
    config.providers.push({ id: provider.id, label: provider.label, baseUrl, apiKey: room ? "" : apiKey,
      ...(provider.enabled !== undefined ? { enabled: provider.enabled } : {}),
      ...(provider.models ? { models: [...provider.models] } : {}),
      ...(modelInfo ? { modelInfo } : {}),
      ...(provider.modelsFetchedAt !== undefined ? { modelsFetchedAt: provider.modelsFetchedAt } : {}) });
  }
  if (input.defaultModel !== undefined) {
    if (!validAiModelRef(input.defaultModel)) throw localizedError("aiConfigCheckTheDefaultAIModel");
    setDefaultModel(config, { providerId: input.defaultModel.providerId, model: input.defaultModel.model });
  }
  config.presets = Array.isArray(input.presets) ? input.presets.map(preset => {
    if (!preset || typeof preset.id !== "string" || typeof preset.label !== "string" || !validAiModelRef(preset)
      || preset.temperature !== undefined && (typeof preset.temperature !== "number" || !Number.isFinite(preset.temperature))
      || preset.reasoningEffort !== undefined && typeof preset.reasoningEffort !== "string") {
      throw localizedError("aiConfigCheckThePreviousAISettings");
    }
    return { id: preset.id, label: preset.label, providerId: preset.providerId, model: preset.model,
      ...(preset.temperature !== undefined ? { temperature: preset.temperature } : {}),
      ...(preset.reasoningEffort !== undefined ? { reasoningEffort: preset.reasoningEffort } : {}) };
  }) : [];
  config.defaultPresetId = typeof input.defaultPresetId === "string" ? input.defaultPresetId : "";
  config.network = { roomId: input.network?.roomId ? parseAiRoomId(input.network.roomId) : "" };
  config.updatedAt = input.updatedAt;
  for (const kind of ["tts", "stt"] as const) {
    const voice = input[kind];
    if (voice === undefined) continue;
    if (!voice || typeof voice.model !== "string" || !validAiModel(voice.model)
      || voice.providerId !== undefined && typeof voice.providerId !== "string"
      || voice.voice !== undefined && typeof voice.voice !== "string"
      || voice.speed !== undefined && (typeof voice.speed !== "number" || !Number.isFinite(voice.speed))) {
      throw localizedError("aiConfigCheckTheAIAudioSettings");
    }
    config[kind] = { model: voice.model,
      ...(voice.providerId !== undefined ? { providerId: voice.providerId } : {}),
      ...(voice.voice !== undefined ? { voice: voice.voice } : {}),
      ...(voice.speed !== undefined ? { speed: voice.speed } : {}) };
  }
  return config;
}

function validAiModel(model: string): boolean {
  return model.length <= 200 && !/[\x00-\x1f\x7f]/.test(model);
}

function validAiModelRef(value: unknown): value is { providerId: string; model: string } {
  return isModelRef(value) && !!value.providerId && validAiModel(value.model);
}

export function parseAiLocalSettings(value: unknown): LlmLocalSettings {
  const local = emptyAiLocalSettings();
  if (!value || typeof value !== "object") return local;
  const input = value as Partial<LlmLocalSettings>;
  for (const task of AI_TASKS) {
    const entry = input.tasks?.[task.id];
    if (!entry) continue;
    if (!AI_REASONING_EFFORTS.includes(entry.reasoningEffort) || entry.ref !== undefined && !validAiModelRef(entry.ref)) {
      throw localizedError("aiConfigCheckTheAITaskSettings");
    }
    local.tasks[task.id] = { reasoningEffort: entry.reasoningEffort,
      ...(entry.ref ? { ref: { providerId: entry.ref.providerId, model: entry.ref.model } } : {}) };
  }
  local.recentModels = Array.isArray(input.recentModels) ? input.recentModels.filter(validAiModelRef).slice(0, 8).map(ref => ({ providerId: ref.providerId, model: ref.model })) : [];
  // Provider hosting is unavailable in this extension. Persisting an enabled switch would misrepresent its state.
  return local;
}

export function migrateAiSettings(value: unknown): SharedLlmConfigV1 {
  if (value && typeof value === "object" && "v" in value) return parseAiConfig(value);
  const config = emptyLlmConfig();
  const legacy = value === undefined ? defaultAiSettings : parseAiSettings(value);
  if (legacy.mode === "none") return config;
  let providerId: string;
  if (legacy.mode === "room") {
    providerId = createRoomProvider(config, { roomId: legacy.roomId, label: "AI Network" }).id;
    config.network.roomId = legacy.roomId;
    patchProvider(config, providerId, { models: [legacy.model || AI_ROOM_DEFAULT_MODEL] });
  } else {
    providerId = createProvider(config, t("aiConfigOpenAICompatibleAPI"));
    patchProvider(config, providerId, { baseUrl: legacy.baseUrl, apiKey: legacy.apiKey, models: [legacy.model] });
  }
  setDefaultModel(config, { providerId, model: legacy.model || AI_ROOM_DEFAULT_MODEL });
  migrateSharedLlmConfig(config);
  config.updatedAt = new Date().toISOString();
  return config;
}

export const defaultAiSettings: AiSettings = {
  mode: "none", roomId: "", baseUrl: MISTL_BASE_URL, model: "", apiKey: "",
};

export interface AiMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiModelInfo {
  kind?: string;
  metered?: boolean;
}

export interface AiProvider {
  peerId: string;
  models: string[];
  modelInfo?: Record<string, AiModelInfo>;
}

export interface AiStatus {
  providers: AiProvider[];
  rooms?: Record<string, { providers: AiProvider[]; roomStatus?: AiStatus["roomStatus"] }>;
  roomStatus?: "connecting" | "online" | "error";
  running?: boolean;
  tagging?: { state: "running" | "completed" | "empty" | "failed" | "cancelled"; total: number; processed: number };
  lastSuccessAt?: number;
  lastFailureAt?: number;
  error?: string;
  errorCode?: AiErrorCode;
}

export interface AiNameProposal {
  artist: string;
  title: string;
}

export interface AiCachedTags {
  checkedAt: number;
  tags: string[];
  /** null はフォールバック曲に対して候補が返らなかったことを示す。 */
  nameProposal?: AiNameProposal | null;
}

export type AiEnrichment = AiCachedTags | { nameCheckedAt: number; name?: AiNameProposal } | { nameProposal: AiNameProposal | null };
export type AiTagCache = Record<string, AiCachedTags>;

export function normalizeAiBaseUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return;
  try {
    const url = new URL(value.trim());
    if (url.username || url.password || url.search || url.hash) return;
    if (url.protocol !== "https:" && !(url.protocol === "http:"
      && (url.hostname === "127.0.0.1" || url.hostname === "localhost"))) return;
    return url.href.replace(/\/+$/, "");
  } catch {
    return;
  }
}

export function aiHttpsPermission(baseUrl: string): string | undefined {
  const url = new URL(baseUrl);
  return url.protocol === "https:" ? `https://${url.hostname}/*` : undefined;
}

export function parseAiSettings(value: unknown): AiSettings {
  const input = value as Partial<AiSettings> | null;
  if (!input || (input.mode !== "none" && input.mode !== "room" && input.mode !== "http")) {
    throw localizedError("aiConfigCheckTheAIConnectionMethod");
  }
  const roomId = typeof input.roomId === "string" ? input.roomId.trim() : "";
  const model = typeof input.model === "string" ? input.model.trim() : "";
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  const baseUrl = normalizeAiBaseUrl(input.baseUrl);
  if (input.mode === "room" && (!roomId || roomId.length > 128 || roomId === JUKEBOX_ROOM_ID || /[\s\x00-\x1f\x7f]/.test(roomId))) {
    throw localizedError("aiConfigEnterARoomIDDedicatedToAI");
  }
  if (input.mode === "http" && (!baseUrl || !model)) throw localizedError("aiConfigChooseAnAPIBaseURLAndModel");
  if (model.length > 200 || /[\x00-\x1f\x7f]/.test(model) || apiKey.length > 4096 || /[^\x21-\x7e]/.test(apiKey)) {
    throw localizedError("aiConfigCheckTheAIModelNameOrAPIKey");
  }
  return { mode: input.mode, roomId: roomId.slice(0, 128), baseUrl: baseUrl ?? MISTL_BASE_URL, model, apiKey,
    ...(input.reasoningEffort && AI_REASONING_EFFORTS.includes(input.reasoningEffort) ? { reasoningEffort: input.reasoningEffort } : {}) };
}
