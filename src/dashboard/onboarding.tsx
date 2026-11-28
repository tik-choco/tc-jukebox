import { useEffect, useId, useState } from "preact/hooks";
import type { Consent, GlobalMode } from "../shared/consent";
import type { DashboardRequest } from "../shared/messages";

type Request = Omit<Extract<DashboardRequest, { type: "consent-update" }>, "target">;
type Props = { consent?: Consent; pending: boolean; send: (request: Request, success?: string) => Promise<boolean>; compact?: boolean };

export function ConsentPanel({ consent, pending, send, compact = false }: Props) {
  const [global, setGlobal] = useState<GlobalMode | "">(consent?.global ?? "");
  const [autoImport, setAutoImport] = useState(consent?.autoImport ?? false);
  const [allSites, setAllSites] = useState(consent?.allSites ?? false);
  const [shareLibrary, setShareLibrary] = useState<"all" | "selected" | "">("");
  const [notice, setNotice] = useState("");
  const [requesting, setRequesting] = useState(false);
  const helpId = useId();
  const autoImportId = useId();
  const allSitesId = useId();
  useEffect(() => {
    setGlobal(consent?.global ?? "");
    setAutoImport(consent?.autoImport ?? false);
    setAllSites(consent?.allSites ?? false);
    setShareLibrary("");
  }, [consent?.decidedAt, consent?.global, consent?.autoImport, consent?.allSites]);
  const needsLibraryChoice = global === "share" && consent?.global !== "share";
  const submitHelp = requesting ? "サイトへのアクセス権限を確認中です。" : pending ? "処理の完了をお待ちください。" : !global ? "GLOBAL の利用方法を選んでください。" : needsLibraryChoice && !shareLibrary ? "ライブラリの共有方法を選んでください。" : "";
  const requestAllSites = async () => {
    setNotice("");
    setRequesting(true);
    try {
      const granted = await chrome.permissions.request({ origins: ["<all_urls>"] });
      setAllSites(granted);
      if (!granted) setNotice("すべてのサイトへのアクセスが許可されなかったため、対象の音楽サイトだけに表示します。");
      return granted;
    } catch { setAllSites(false); setNotice("サイトへのアクセスを許可できませんでした。"); return false; }
    finally { setRequesting(false); }
  };
  return <form class="panel settings-panel consent-panel" onSubmit={async event => {
    event.preventDefault();
    if (!global || (needsLibraryChoice && !shareLibrary)) return;
    if (allSites && !consent?.allSites && !await requestAllSites()) return;
    await send({ type: "consent-update", global, autoImport, allSites, ...(needsLibraryChoice && shareLibrary ? { shareLibrary } : {}) }, "同意の設定を保存しました。");
  }}>
    {!compact && <h2>{consent ? "共有とプライバシー" : "はじめに"}</h2>}
    {!consent && <p>ネットワーク機能を利用する前に、使いたい機能を選んでください。後から設定で変更できます。</p>}
    <fieldset disabled={pending || requesting}>
      <legend>GLOBAL の音楽おすすめ</legend>
      <label class="check"><input type="radio" name={compact ? "quick-global" : "global"} value="off" checked={global === "off"} onChange={() => setGlobal("off")} />使わない</label>
      <p class="description">GLOBAL に接続しません。ピアからのおすすめは使えません。</p>
      <label class="check"><input type="radio" name={compact ? "quick-global" : "global"} value="receive" checked={global === "receive"} onChange={() => setGlobal("receive")} />受け取るだけ</label>
      <p class="description">GLOBAL のピアに共有リストの要求を送り、曲情報を受け取って端末内でおすすめを計算します。自分の曲・好みのベクトル・座標は送りません。</p>
      <label class="check"><input type="radio" name={compact ? "quick-global" : "global"} value="share" checked={global === "share"} onChange={() => setGlobal("share")} />匿名で共有</label>
      <p class="description">送り先は GLOBAL の通信相手です。送るものは共有に設定した曲の曲名・アーティスト・タグ・YouTube/Spotify の ID・アートワークの URL・評価、好みのベクトルと座標です。表示名・DID・再生履歴・日時・閲覧中のページは送りません。</p>
      <p class="description">匿名でも音楽の好みから個人の特徴が推測される場合があります。WebRTC では通信相手に IP アドレスが見えます。フレンドは接続 ID を照合して自分の匿名プロフィールを特定できます。受け取るだけの場合も WebRTC の接続に IP アドレスを使用します。</p>
      {needsLibraryChoice && <fieldset><legend>ライブラリの曲も共有しますか</legend>
        <label class="check"><input type="radio" name={compact ? "quick-library-share" : "library-share"} checked={shareLibrary === "all"} onChange={() => setShareLibrary("all")} />すべて共有 (低評価の曲を除く)</label>
        <label class="check"><input type="radio" name={compact ? "quick-library-share" : "library-share"} checked={shareLibrary === "selected"} onChange={() => setShareLibrary("selected")} />選んで共有 (曲ごとの共有設定を使用)</label>
      </fieldset>}
      <label class="toggle-row"><input type="checkbox" role="switch" aria-describedby={autoImportId} checked={autoImport} onChange={event => setAutoImport(event.currentTarget.checked)} />聴いた曲を自動で取り込む</label>
      <p id={autoImportId} class="description">対象サイト (Spotify / YouTube Music / Apple Music / SoundCloud / Amazon Music / YouTube の音楽動画) で再生中の曲名・アーティスト・アルバム・再生状態だけを Media Session から読み、同じ曲を累計 30 秒聴いたら端末内のライブラリに追加します。ページの URL や内容は読まず、送りません。追加した曲の曲名とアーティストは補完のため iTunes / MusicBrainz / YouTube 検索に送られます。</p>
      <label class="toggle-row"><input type="checkbox" role="switch" aria-describedby={allSitesId} checked={allSites} onChange={event => { setNotice(""); setAllSites(event.currentTarget.checked); }} />すべてのサイトにミニプレーヤーを表示</label>
      <p id={allSitesId} class="description">オンで保存すると全サイトへのアクセス権限を要求し、ミニプレーヤーを表示します。表示に使う権限で、閲覧中のページを共有しません。</p>
    </fieldset>
    <a href="https://github.com/tik-choco/tc-jukebox/blob/develop/PRIVACY.md" target="_blank" rel="noreferrer">プライバシーポリシー</a>
    {notice && <p role="status">{notice}</p>}
    {submitHelp && <p id={helpId} class="description">{submitHelp}</p>}
    <button type="submit" class="primary" disabled={Boolean(submitHelp)} aria-describedby={submitHelp ? helpId : undefined}>{consent ? "同意の設定を保存" : "始める"}</button>
  </form>;
}
