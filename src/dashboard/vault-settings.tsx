import { localizedMessage as t } from "../shared/localized-message";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { VAULT_SETTING_FIELDS } from "../shared/vault-settings-fields";
import { createVaultProxy } from "./vault-proxy";
import type { VaultProxy } from "./vault-proxy";

const statusLabels = {
  off: "オフ", searching: "保管先を探しています", noProvider: "保管先が見つかりません",
  restoring: "復元中", saving: "保存中", saved: "保存済み", restored: "復元済み",
  upToDate: "最新です",
};

export function VaultSettingsPanel({ active = true }: { active?: boolean; children?: preact.ComponentChildren }) {
  const [proxy] = useState<VaultProxy>(() => createVaultProxy());
  const [view, setView] = useState(proxy.getView);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [room, setRoom] = useState("");
  const [codeInput, setCodeInput] = useState("");
  const [revealed, setRevealed] = useState<string | null>(null);
  const revealedInput = useRef<HTMLInputElement>(null);
  const importedInput = useRef<HTMLInputElement>(null);
  const secretGeneration = useRef(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const hideRevealed = useCallback(() => {
    secretGeneration.current += 1;
    if (revealedInput.current) revealedInput.current.value = "";
    setRevealed(null);
  }, []);
  const clearSecrets = useCallback(() => {
    hideRevealed();
    if (importedInput.current) importedInput.current.value = "";
    setCodeInput("");
  }, [hideRevealed]);
  useEffect(() => { if (!active) hideRevealed(); }, [active, hideRevealed]);
  useEffect(() => {
    const visibilityChanged = () => { if (document.visibilityState === "hidden") clearSecrets(); };
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("pagehide", clearSecrets);
    return () => {
      clearSecrets();
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("pagehide", clearSecrets);
    };
  }, [clearSecrets]);
  useEffect(() => {
    if (!revealed) return;
    const timeout = setTimeout(clearSecrets, 60_000);
    return () => clearTimeout(timeout);
  }, [revealed, clearSecrets]);
  useEffect(() => {
    const unsubscribe = proxy.subscribe(setView);
    void proxy.refresh().catch(error => setMessage(error instanceof Error ? error.message : t("vaultErrorLoad")));
    return () => { unsubscribe(); proxy.dispose(); };
  }, [proxy]);
  useEffect(() => setRoom(view.room), [view.room]);
  const run = async (action: () => Promise<unknown>) => {
    setPending(true);
    setMessage("");
    try { await action(); }
    catch (error) { setMessage(error instanceof Error ? error.message : t("vaultErrorOperation")); }
    finally { setPending(false); }
  };
  const enabled = view.mode !== "off";
  const busy = pending || view.status === "saving" || view.status === "restoring";
  return <section class="panel settings-panel" aria-labelledby="vault-heading">
    <h2 id="vault-heading">バックアップと同期 (mistvault)</h2>
    <label class="toggle-row"><input type="checkbox" role="switch" checked={enabled} disabled={busy} aria-describedby={busy ? "vault-status" : undefined} onChange={() => {
      clearSecrets();
      void run(() => enabled ? proxy.disable() : proxy.enable());
    }} />暗号化バックアップと同期を有効にする</label>
    <label class="toggle-row"><input type="checkbox" role="switch" checked={view.appEnabled} disabled={!enabled || busy} aria-describedby={!enabled ? "vault-disabled" : busy ? "vault-status" : undefined} onChange={event => {
      const checked = event.currentTarget.checked;
      void run(() => proxy.setAppEnabled(checked));
    }} />TC Jukebox のデータを保存する</label>
    {!enabled && <p id="vault-disabled" class="description">データを保存するには暗号化バックアップと同期をオンにしてください。</p>}
    <p id="vault-status" role="status" class="description">{message || view.error || (pending && view.status !== "saving" && view.status !== "restoring" ? "保管庫を処理中…" : view.status === "error" ? t("vaultErrorStatus") : statusLabels[view.status])}</p>
    {enabled && <>
      <details><summary>保存先ルームの設定</summary><form onSubmit={event => {
        event.preventDefault();
        void run(async () => { if (!await proxy.configure("custom", room)) throw new Error(t("vaultErrorRoom")); });
      }}>
        <label>保存先ルーム<input value={room} onInput={event => setRoom(event.currentTarget.value)} autoComplete="off" spellcheck={false} /></label>
        <div class="actions"><button disabled={busy}>指定したルームを使用</button><button type="button" disabled={busy} onClick={() => void run(() => proxy.configure("auto"))}>自動ルームを使用</button></div>
      </form>
      <p class="description">現在のルーム <code>{view.room || view.autoRoom || "準備中"}</code></p>
      <p class="description">mistl の「Storage → 分散保管庫」に、表示されたルームを登録してください (<code>mistl escrow rooms add &lt;room&gt;</code>、登録後に mistl の再起動が必要)。</p></details>
      {!view.appEnabled && <p class="description" id="vault-app-disabled">保存と復元には TC Jukebox のデータ保存をオンにしてください。</p>}
      <div class="actions"><button class="filled" disabled={busy || !view.appEnabled} aria-describedby={!view.appEnabled ? "vault-app-disabled" : "vault-status"} onClick={() => void run(() => proxy.saveNow())}>{view.status === "saving" ? "保存中…" : "今すぐ保存"}</button><button disabled={busy || !view.appEnabled} aria-describedby={!view.appEnabled ? "vault-app-disabled" : "vault-status"} onClick={() => void run(() => proxy.restoreNow())}>{view.status === "restoring" ? "復元・同期中…" : "今すぐ復元・同期"}</button></div>
      <p class="description">添付ファイル {view.parts.stored} 件保存済み・{view.parts.pending} 件待機・{view.parts.omitted} 件省略</p>
    </>}
    <details onToggle={event => { if (!event.currentTarget.open) clearSecrets(); }}><summary>保管庫コード</summary>
    <p id="vault-code-help" class="description">コードを知っている人は保管庫を読み書きできます。安全に保管してください。{!view.hasCode && " コードはまだありません。"}</p>
    <div class="actions"><button disabled={busy || !view.hasCode} aria-describedby="vault-code-help" onClick={() => {
      if (revealed) { clearSecrets(); return; }
      const generation = secretGeneration.current;
      void run(async () => {
        const code = await proxy.revealCode();
        if (activeRef.current && generation === secretGeneration.current && document.visibilityState !== "hidden") setRevealed(code);
      });
    }}>{revealed ? "コードを隠す" : "コードを表示"}</button></div>
    {revealed && <label>保管庫コード<input ref={revealedInput} readOnly value={revealed} autoComplete="off" spellcheck={false} onFocus={event => event.currentTarget.select()} /></label>}
    <form onSubmit={event => {
      event.preventDefault();
      const code = codeInput.trim();
      clearSecrets();
      void run(async () => { if (!await proxy.importCode(code)) throw new Error(t("vaultErrorCode")); });
    }}>
      <label>別の端末の保管庫コード<input ref={importedInput} type="password" value={codeInput} onInput={event => setCodeInput(event.currentTarget.value)} autoComplete="off" spellcheck={false} /></label>
      <button disabled={busy || !codeInput.trim()}>コードを読み込む</button>
    </form></details>
    <details><summary>保存するもの・しないもの</summary>
      <p class="description">保存するもの</p><ul><li>曲、いいね・低評価、再生・スキップ数、共有設定、フレンド非表示、追加日時、曲の別名キー</li><li>プレイリスト、ミックス</li><li>{VAULT_SETTING_FIELDS.map(field => field.label).join("、")}</li><li>添付ファイル (今後の生成音声用)</li></ul>
      <p class="description">保存しないもの</p><ul><li>DID の秘密鍵、フレンドの鍵・招待の秘密情報</li><li>AI の API キー・接続先、Spotify のトークン</li><li>表示名、音量、ミニプレーヤーの位置、キャッシュ、ピア情報、保管庫コード</li></ul>
    </details>
  </section>;
}
