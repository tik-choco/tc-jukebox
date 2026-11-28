import { JUKEBOX_ROOM_ID } from "../core/constants";

/** mistl (tik-choco の AI Network クライアント) が既定で待ち受ける OpenAI 互換 API。検出は設定画面を開いたときだけ行う。 */
export const MISTL_BASE_URL = "http://127.0.0.1:6478/v1";

export interface AiSettings {
  mode: "none" | "room" | "http";
  roomId: string;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export const defaultAiSettings: AiSettings = {
  mode: "none", roomId: "", baseUrl: MISTL_BASE_URL, model: "", apiKey: "",
};

export interface AiMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiProvider {
  peerId: string;
  models: string[];
}

export interface AiStatus {
  providers: AiProvider[];
  roomStatus?: "connecting" | "online" | "error";
  running?: boolean;
  lastSuccessAt?: number;
  lastFailureAt?: number;
  error?: string;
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

export type AiEnrichment = AiCachedTags | { nameCheckedAt: number; name?: AiNameProposal };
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
    throw new Error("AI の接続方式を確認してください。");
  }
  const roomId = typeof input.roomId === "string" ? input.roomId.trim() : "";
  const model = typeof input.model === "string" ? input.model.trim() : "";
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  const baseUrl = normalizeAiBaseUrl(input.baseUrl);
  if (input.mode === "room" && (!roomId || roomId.length > 128 || roomId === JUKEBOX_ROOM_ID || /[\s\x00-\x1f\x7f]/.test(roomId))) {
    throw new Error("AI 専用のルーム ID を入力してください。");
  }
  if (input.mode === "http" && (!baseUrl || !model)) throw new Error("API の Base URL とモデルを選択してください。");
  if (model.length > 200 || /[\x00-\x1f\x7f]/.test(model) || apiKey.length > 4096 || /[^\x21-\x7e]/.test(apiKey)) {
    throw new Error("AI のモデル名または API キーを確認してください。");
  }
  return { mode: input.mode, roomId: roomId.slice(0, 128), baseUrl: baseUrl ?? MISTL_BASE_URL, model, apiKey };
}
