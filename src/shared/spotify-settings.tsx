import { useEffect, useId, useState } from "preact/hooks";
import { getBuiltInSpotifyClientId } from "./spotify-config";

type SpotifyCommand =
  | { type: "settings-update"; settings: { spotifyClientId: string } }
  | { type: "spotify-connect" | "spotify-disconnect" | "spotify-import" };

interface Props {
  clientId: string;
  connected: boolean;
  displayName?: string;
  error?: string;
  pending: boolean;
  consentPending: boolean;
  consentSettingsHref?: string;
  send: (command: SpotifyCommand, success?: string) => Promise<boolean>;
}

export function SpotifySettings({ clientId, connected, displayName, error, pending, consentPending, consentSettingsHref, send }: Props) {
  const builtIn = getBuiltInSpotifyClientId();
  const [custom, setCustom] = useState(Boolean(clientId) || !builtIn);
  const [draft, setDraft] = useState(clientId);
  const [copyStatus, setCopyStatus] = useState("");
  const helpId = useId();
  useEffect(() => {
    setDraft(clientId);
    setCustom(Boolean(clientId) || !builtIn);
  }, [clientId, builtIn]);
  const redirect = chrome.identity?.getRedirectURL("spotify") ?? "";
  const selected = custom ? draft.trim() : "";
  const valid = custom ? /^[0-9a-f]{32}$/i.test(selected) : Boolean(builtIn);
  const canSave = selected === "" || valid;
  const unavailable = pending ? "Spotify の操作を処理中です。" : consentPending ? "先に共有とプライバシーの設定を保存してください。" : !connected && !valid ? "詳細設定で Spotify Client ID を入力してください。" : "";
  const save = () => send({ type: "settings-update", settings: { spotifyClientId: selected } }, "Spotify の設定を保存しました。");
  const login = async () => {
    if (selected !== clientId && !await save()) return;
    await send({ type: "spotify-connect" }, "Spotify にログインしました。");
  };
  return <section class="panel settings-panel spotify-settings" aria-label="Spotify アカウント連携">
    <h2>Spotify アカウント連携</h2>
    <p class="description">Spotify の上位曲をまとめて取り込めます。</p>
    {connected ? <>
      <p role="status">ログイン中{displayName ? ` (${displayName})` : ""}</p>
      <div class="actions">
        <button disabled={pending} onClick={() => void send({ type: "spotify-disconnect" }, "Spotify からログアウトしました。")}>ログアウト</button>
        <button class="filled" disabled={pending || consentPending} aria-describedby={unavailable ? helpId : undefined} onClick={() => void send({ type: "spotify-import" }, "Spotify の上位曲を取り込みました。")}>上位 50 曲を取り込む</button>
      </div>
    </> : <button class="filled" disabled={pending || consentPending || !valid} aria-describedby={unavailable ? helpId : undefined} onClick={() => void login()}>Spotify でログイン</button>}
    {unavailable && <p id={helpId} class="description">{!pending && consentPending && consentSettingsHref ? <>先に<a href={consentSettingsHref}>共有とプライバシーの設定</a>を保存してください。</> : unavailable}</p>}
    {error && <p role="alert">{error}</p>}
    <p class="description">試験モードでは登録された利用者だけが利用できます。一般公開には Extended Quota の承認が必要です。</p>
    <details class="spotify-details">
      <summary>詳細設定 (自分の Spotify アプリを使う)</summary>
      {builtIn && <label class="toggle-row"><input type="checkbox" role="switch" checked={custom} disabled={pending} onChange={event => {
        const checked = event.currentTarget.checked;
        if (checked) setCustom(true);
        else {
          event.currentTarget.checked = custom;
          void send({ type: "settings-update", settings: { spotifyClientId: "" } }, "組み込みの Spotify アプリに切り替えました。").then(saved => {
            if (saved) { setCustom(false); setDraft(""); }
          });
        }
      }} />自分の Spotify Client ID を使う</label>}
      {custom && <>
        <label>Spotify Client ID<input value={draft} disabled={pending} onInput={event => setDraft(event.currentTarget.value)} autoComplete="off" spellcheck={false} /></label>
        <p class="description">32 桁の 16 進数を入力してください。アプリを切り替えるとログイン情報を消去します。</p>
        <label>リダイレクト URI<input readOnly value={redirect} onFocus={event => event.currentTarget.select()} /></label>
        <div class="actions">
          <button disabled={pending || !canSave} onClick={() => void save()}>Spotify の設定を保存</button>
          <button onClick={async () => {
            try {
              await navigator.clipboard.writeText(redirect);
              setCopyStatus("コピーしました。");
            } catch { setCopyStatus("URI を選択してコピーしてください。"); }
          }}>URI をコピー</button>
        </div>
        {copyStatus && <p role="status" class="description">{copyStatus}</p>}
      </>}
    </details>
  </section>;
}
