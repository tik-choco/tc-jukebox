import type { AiSettings } from "./ai-config";
import { currentConsent } from "./consent";

export interface AiConsent {
  at: number;
  target: string;
}

export function aiTarget(settings: AiSettings): string {
  return JSON.stringify([settings.mode, settings.mode === "room" ? settings.roomId : settings.baseUrl, settings.model]);
}

export function hasAiConsent(data: { consent?: unknown; aiConsent?: AiConsent; settings: { ai: AiSettings } }): boolean {
  const consent = data.aiConsent;
  return !!currentConsent(data.consent) && data.settings.ai.mode !== "none"
    && !!consent && Number.isFinite(consent.at) && consent.at > 0 && consent.target === aiTarget(data.settings.ai);
}

export function confirmAiUse(settings: AiSettings): boolean {
  if (settings.mode === "none") return true;
  const destination = settings.mode === "room" ? `AI Network ルーム ${settings.roomId}` : settings.baseUrl;
  const auth = settings.mode === "http" && settings.apiKey ? "認証には API キーも送ります。" : "";
  return window.confirm(`AI への送信を有効にしますか。\n送り先 ${destination}\nモデル ${settings.model || "接続先の提供者が選択"}\n送る内容 曲名・アーティスト・既存タグ、曲名解析用の動画タイトルとチャンネル名。ミックス作成では表示名と上位タグも送ります。作曲では確認画面で表示するプロンプトを送ります。${auth}\n目的 曲名の解析、タグの補完、ミックスの構成、作曲。`);
}

export function confirmAiModels(baseUrl: string): boolean {
  return window.confirm(`モデル一覧を取得しますか。\n送り先 ${baseUrl}\nモデル一覧の取得と接続確認を行います。入力した API キーを接続先に送ります。`);
}
