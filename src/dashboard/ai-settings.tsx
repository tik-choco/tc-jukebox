import { useEffect, useState } from "preact/hooks";
import { aiHttpsPermission, defaultAiSettings, MISTL_BASE_URL, normalizeAiBaseUrl } from "../shared/ai-config";
import type { AiSettings } from "../shared/ai-config";
import type { DashboardRequest } from "../shared/messages";
import type { LocalData } from "../shared/storage";

type Command<T = DashboardRequest> = T extends DashboardRequest ? Omit<T, "target"> : never;
type Props = {
  settings?: AiSettings;
  taggingEnabled?: boolean;
  status: LocalData["aiStatus"];
  pending: boolean;
  send: (message: Command, success?: string) => Promise<boolean>;
};

/** Called directly from the click handler so Chrome retains its user gesture. */
export async function requestAiOrigin(baseUrl: string): Promise<boolean> {
  const origin = aiHttpsPermission(baseUrl);
  if (!origin) return true;
  return chrome.permissions.request({ origins: [origin] });
}

function modelList(reply: unknown): string[] | undefined {
  if (!reply || typeof reply !== "object") return;
  const result = reply as { ok?: unknown; models?: unknown };
  if (result.ok !== true || !Array.isArray(result.models)) return;
  return [...new Set(result.models.filter((model): model is string => typeof model === "string" && model.length > 0 && model.length <= 200))].slice(0, 1000);
}

export function AiSettingsPanel({ settings, taggingEnabled = true, status, pending, send }: Props) {
  const [draft, setDraft] = useState<AiSettings>({ ...defaultAiSettings, ...settings });
  const [enabled, setEnabled] = useState(taggingEnabled);
  const [models, setModels] = useState<string[]>([]);
  const [mistlModels, setMistlModels] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => setDraft({ ...defaultAiSettings, ...settings }), [settings?.mode, settings?.roomId, settings?.baseUrl, settings?.model, settings?.apiKey]);
  useEffect(() => setEnabled(taggingEnabled), [taggingEnabled]);
  useEffect(() => {
    let active = true;
    void chrome.runtime.sendMessage({ target: "background", type: "ai-probe-mistl" }).then(reply => {
      const found = modelList(reply);
      if (active && found?.length) setMistlModels(found);
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  const set = <K extends keyof AiSettings>(key: K, value: AiSettings[K]) => setDraft(previous => ({ ...previous, [key]: value }));
  const authorize = async () => {
    const baseUrl = normalizeAiBaseUrl(draft.baseUrl);
    if (!baseUrl) throw new Error("HTTPS または localhost / 127.0.0.1 の API URL を入力してください。");
    if (!await requestAiOrigin(baseUrl)) throw new Error("API への接続権限が許可されませんでした。");
    return baseUrl;
  };
  const loadModels = async () => {
    setBusy(true);
    setNotice("");
    try {
      const baseUrl = await authorize();
      const reply: unknown = await chrome.runtime.sendMessage({ target: "background", type: "ai-models", baseUrl, apiKey: draft.apiKey });
      const found = modelList(reply);
      if (!found?.length) throw new Error("モデルを取得できませんでした。URL と接続先を確認してください。");
      setModels(found);
      setDraft(previous => ({ ...previous, baseUrl, model: found.includes(previous.model) ? previous.model : found[0] }));
      setNotice(`${found.length} 件のモデルを取得しました。`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "モデルを取得できませんでした。");
    } finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true);
    setNotice("");
    try {
      const ai = { ...draft };
      if (ai.mode === "http") {
        ai.baseUrl = await authorize();
        if (!ai.model.trim()) throw new Error("モデル一覧からモデルを選んでください。");
      }
      if (ai.mode === "room" && !ai.roomId.trim()) throw new Error("Room ID を入力してください。");
      await send({ type: "settings-update", settings: { ai } }, "AI の設定を保存しました。");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "設定を保存できませんでした。");
    } finally { setBusy(false); }
  };
  const disabled = pending || busy;
  const providers = status?.providers ?? [];
  const selectableModels = draft.model && !models.includes(draft.model) ? [draft.model, ...models] : models;
  return <section class="panel settings-panel ai-settings">
    <h2>AI (任意)</h2>
    <p class="description">曲名・アーティスト名・既存タグが、選んだ AI (ルームの提供者または指定 API) に送られます。AI を使わずにすべての基本機能を利用できます。</p>
    {settings && settings.mode !== "none" && <label class="check"><input type="checkbox" checked={enabled} disabled={disabled} onChange={event => {
      const value = event.currentTarget.checked;
      event.currentTarget.checked = enabled;
      void send({ type: "settings-update", settings: { aiTaggingEnabled: value } }).then(saved => { if (saved) setEnabled(value); });
    }} />AI タグ付け</label>}
    <label>接続方式<select value={draft.mode} disabled={disabled} onChange={event => {
      const mode = event.currentTarget.value as AiSettings["mode"];
      setDraft(previous => ({ ...previous, mode, model: "" }));
      setModels([]);
    }}>
      <option value="none">なし</option><option value="room">AI Network ルーム</option><option value="http">ローカル・OpenAI 互換 API</option>
    </select></label>
    {mistlModels && <div class="ai-discovery"><p class="description">mistl が見つかりました。</p><button type="button" disabled={disabled} onClick={() => {
      setModels(mistlModels);
      setDraft(previous => ({ ...previous, mode: "http", baseUrl: MISTL_BASE_URL, model: mistlModels[0], apiKey: "" }));
      setNotice("mistl を選択しました。「AI の設定を保存」で有効になります。");
    }}>使う</button></div>}
    {draft.mode === "room" && <>
      <label>Room ID<input maxLength={128} disabled={disabled} value={draft.roomId} onInput={event => set("roomId", event.currentTarget.value)} autoComplete="off" spellcheck={false} /></label>
      <label>モデル名 (任意)<input maxLength={200} disabled={disabled} value={draft.model} onInput={event => set("model", event.currentTarget.value)} placeholder="未指定なら提供者に任せる" autoComplete="off" spellcheck={false} /></label>
    </>}
    {draft.mode === "http" && <>
      <label>Base URL<input type="url" maxLength={2048} disabled={disabled} value={draft.baseUrl} onInput={event => { set("baseUrl", event.currentTarget.value); setModels([]); set("model", ""); }} placeholder={MISTL_BASE_URL} autoComplete="off" spellcheck={false} /></label>
      <label>API キー (任意)<input type="password" maxLength={4096} disabled={disabled} value={draft.apiKey} onInput={event => { set("apiKey", event.currentTarget.value); setModels([]); set("model", ""); }} autoComplete="off" spellcheck={false} /></label>
      <button type="button" disabled={disabled} onClick={() => void loadModels()}>モデル一覧を取得</button>
      <label>モデル<select value={draft.model} disabled={disabled} onChange={event => set("model", event.currentTarget.value)}><option value="">モデルを選択</option>{selectableModels.map(model => <option key={model} value={model}>{model}</option>)}</select></label>
    </>}
    <div class="actions"><button type="button" class="primary" disabled={disabled} onClick={() => void save()}>AI の設定を保存</button><button type="button" disabled={disabled || !enabled || !settings || settings.mode === "none" || status?.running} onClick={() => void send({ type: "ai-tag-now" }, "タグ付けを開始しました。")}>今すぐタグ付け</button></div>
    <div role="status" aria-live="polite" class="description ai-status">
      <p>{settings?.mode === "room" ? `提供者 ${providers.length} 人${status?.roomStatus === "connecting" ? "・接続中…" : status?.roomStatus === "error" ? "・接続エラー" : ""}` : settings?.mode === "http" ? "API を使用" : "無効"}{status?.running ? "・タグ付け中…" : ""}</p>
      {status?.lastSuccessAt && <p>最後の成功 {new Date(status.lastSuccessAt).toLocaleString("ja-JP")}</p>}
      {status?.lastFailureAt && <p>最後の失敗 {new Date(status.lastFailureAt).toLocaleString("ja-JP")}{status.error ? `・${status.error}` : ""}</p>}
      {notice && <p>{notice}</p>}
    </div>
    {settings?.mode === "room" && providers.length > 0 && <ul class="ai-providers">{providers.map(provider => <li key={provider.peerId}><span>{provider.peerId}</span><span>{provider.models.length ? provider.models.join(" / ") : "モデル指定なし"}</span></li>)}</ul>}
  </section>;
}
