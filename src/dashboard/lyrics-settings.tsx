import { useEffect, useState } from "preact/hooks";
import { setLyricsEnabled } from "../shared/lyrics-consent";
import type { LyricsState } from "../shared/lyrics-types";

export function LyricsSettings() {
  const [{ enabled, needsReconfirmation }, setState] = useState<LyricsState>({ enabled: false });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let active = true;
    const load = () => {
      void chrome.runtime.sendMessage({ target: "background", type: "lyrics-state" }).then(reply => {
        if (active) setState({ enabled: reply?.enabled === true,
          needsReconfirmation: reply?.needsReconfirmation === true ? true : undefined });
      }).catch(() => { if (active) setState({ enabled: false }); });
    };
    const changed = (_changes: Record<string, chrome.storage.StorageChange>, area: string) => { if (area === "local") load(); };
    load();
    chrome.storage.onChanged.addListener(changed);
    chrome.permissions?.onRemoved?.addListener(load);
    return () => { active = false; chrome.storage.onChanged.removeListener(changed); chrome.permissions?.onRemoved?.removeListener(load); };
  }, []);
  const toggle = async (value: boolean) => {
    setBusy(true);
    setNotice("");
    try {
      if (await setLyricsEnabled(value)) setState({ enabled: value });
      else if (value) setNotice("歌詞はオフです。同意と LRCLIB への接続権限が必要です。");
    } catch { setNotice("歌詞の設定を変更できませんでした。"); }
    finally { setBusy(false); }
  };
  return <section class="panel settings-panel lyrics-settings">
    <h2>歌詞</h2>
    <p class="description">同期歌詞は既定でオフです。有効にすると、再生中の曲の曲名・アーティスト名・アルバム名・長さを LRCLIB (lrclib.net) に送り、歌詞を表示します。クライアント識別のため、拡張機能名・バージョン・プロジェクトの URL も送ります。</p>
    <p class="description">ライブラリ・好み・再生履歴・名前・DID・リファラー・Cookie は送りません。AI 曲と GLOBAL の試聴では取得しません。歌詞はこの端末に最大 200 曲・30 日保存します。</p>
    {needsReconfirmation && <p class="description">送信内容の説明を更新しました。歌詞の取得を再開するには、設定をオンにしてもう一度同意してください。</p>}
    <label class="toggle-row"><input type="checkbox" role="switch" checked={enabled} disabled={busy} onChange={event => { const value = event.currentTarget.checked; event.currentTarget.checked = enabled; void toggle(value); }} />LRCLIB の歌詞を表示</label>
    <p class="description">オフにすると送信を停止します。「すべてのデータを消去」で歌詞のキャッシュと同意の記録も消去します。</p>
    {notice && <p class="description" role="status">{notice}</p>}
  </section>;
}
