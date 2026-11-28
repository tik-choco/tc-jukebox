import { confirmDialog } from "./confirm-dialog";
import { LYRICS_ORIGIN } from "./lyrics-types";

export function confirmLyricsUse(): Promise<boolean> {
  return confirmDialog({ title: "歌詞の取得を有効にしますか", confirmLabel: "同意して有効にする", sections: [
    { title: "送り先", items: ["LRCLIB (lrclib.net)"] },
    { title: "送る内容", items: ["再生中の曲の曲名・アーティスト名・アルバム名・長さ",
      "クライアント識別のための拡張機能名・バージョン・プロジェクトの URL"] },
    { title: "目的", items: ["歌詞を表示するため"] },
    { title: "送らないもの", items: ["ライブラリ・好み・再生履歴・名前・DID", "リファラー・Cookie"] },
  ], onConfirm: () => chrome.permissions.request({ origins: [LYRICS_ORIGIN] }) });
}

export async function setLyricsEnabled(enabled: boolean): Promise<boolean> {
  if (enabled && !await confirmLyricsUse()) return false;
  const result = await chrome.runtime.sendMessage({ target: "background", type: "lyrics-consent", enabled,
    ...(enabled ? { confirmed: true } : {}) });
  return result?.ok === true;
}
