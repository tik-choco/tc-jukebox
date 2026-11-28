import { confirmDialog } from "./confirm-dialog";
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

export async function confirmAiUse(settings: AiSettings): Promise<boolean> {
  if (settings.mode === "none") return true;
  const destination = settings.mode === "room" ? `AI Network ルーム ${settings.roomId}` : settings.baseUrl;
  const items = ["曲名・アーティスト・既存タグ", "曲名解析用の動画タイトルとチャンネル名", "ミックス作成では表示名と上位タグ", "作曲では確認画面で表示するプロンプト"];
  if (settings.mode === "http" && settings.apiKey) items.push("認証には API キーも送ります。");
  return confirmDialog({ title: "AI への送信を有効にしますか", confirmLabel: "送信を有効にする", sections: [
    { title: "送り先", items: [destination, `モデル ${settings.model || "接続先の提供者が選択"}`] },
    { title: "送る内容", items },
    { title: "目的", items: ["曲名の解析、タグの補完、ミックスの構成、作曲のために送ります。"] },
  ] });
}

export function confirmAiModels(baseUrl: string): Promise<boolean> {
  return confirmDialog({ title: "モデル一覧を取得しますか", confirmLabel: "取得する", sections: [
    { title: "送り先", items: [baseUrl] },
    { title: "送る内容", items: ["入力した API キーを接続先に送ります。"] },
    { title: "目的", items: ["モデル一覧の取得と接続確認を行います。"] },
  ] });
}
