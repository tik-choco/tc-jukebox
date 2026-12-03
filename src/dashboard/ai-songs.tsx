import { localizedMessage } from "../shared/localized-message";
import { confirmDialog } from "../shared/confirm-dialog";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Track } from "../core/types";
import { aiTarget, confirmAiModels, hasAiConsent } from "../shared/ai-consent";
import { aiSongTrack } from "../shared/ai-songs";
import { aiSongPreferencePrompt } from "../shared/ai-song-prompt";
import { filterMusicModels, isMusicModelName } from "../shared/ai-song-response";
import type { MusicModelEntry } from "../shared/ai-song-response";
import type { AiSongProgress, AiSongProgressEvent } from "../shared/ai-song-messages";
import { readLocal, type LocalData } from "../shared/storage";
import { resolveAiTarget } from "../shared/ai-config";
import type { AiModelInfo, AiSettings } from "../shared/ai-config";
import { resolveModel } from "@tik-choco/mistai/llm-config";
import { formatMistaiError, MESSAGES_JA } from "@tik-choco/mistai";
import { aiErrorFromCode, formatAiError, MISTL_ORIGIN_HELP_HREF, MISTL_ORIGIN_NOT_ALLOWED, MistlOriginNotAllowedError } from "../shared/ai-errors";
import { AiSongRow } from "./ai-songs-row";
import type { GlobalAiOffer } from "../shared/global-ai";
import { GlobalAiSongs } from "./global-ai-songs";

type SongRequest = { type: string; id?: string; requestId?: string; title?: string; prompt?: string; model?: string; visibility?: "private" | "friends"; globalShare?: boolean; consentTarget?: string; aiRevision?: string };
type SongReply = { ok: boolean; error?: string; code?: string; models?: string[]; modelEntries?: MusicModelEntry[]; structure?: unknown };

function defaultModel(targetModel: string, explicit: boolean, modelInfo: Map<string, AiModelInfo>): string {
  if (!targetModel) return "";
  if (explicit) return targetModel;
  const kind = modelInfo.get(targetModel)?.kind;
  if (kind === "music") return targetModel;
  if (kind) return "";
  return isMusicModelName(targetModel) ? targetModel : "";
}

export function AiSongsPanel({ data, globalAiSongs = [], onSettings, playlistAction }: {
  data: LocalData;
  globalAiSongs?: GlobalAiOffer[];
  onSettings: () => void;
  playlistAction: (track: Track) => ComponentChildren;
}) {
  const [prompt, setPrompt] = useState("");
  const ai = resolveAiTarget(data.settings, "composition");
  const explicitCompositionTask = "v" in data.settings.ai && !!data.settings.aiLocal?.tasks?.composition?.ref;
  const resolvedRef = "v" in data.settings.ai ? resolveModel(data.settings.ai, data.settings.aiLocal?.tasks?.composition?.ref) : null;
  const configuredProvider = resolvedRef && "v" in data.settings.ai
    ? data.settings.ai.providers.find(provider => provider.id === resolvedRef.providerId) : undefined;
  const roomProviders = ai?.mode === "room" && data.aiStatus?.rooms && Object.hasOwn(data.aiStatus.rooms, ai.roomId)
    ? data.aiStatus.rooms[ai.roomId].providers : [];
  const roomModelInfo = new Map<string, AiModelInfo>(Object.entries(configuredProvider?.modelInfo ?? {}).map(([id, info]) => [id, { ...info }]));
  const roomModelEntries: { id: string; kind?: string; metered?: boolean }[] = [];
  for (const provider of roomProviders) {
    for (const id of provider.models) {
      const info = provider.modelInfo && Object.hasOwn(provider.modelInfo, id) ? provider.modelInfo[id] : undefined;
      if (info) {
        const existing = roomModelInfo.get(id);
        if (!existing) roomModelInfo.set(id, { ...info });
        else {
          if (!existing.kind && info.kind) existing.kind = info.kind;
          if (info.metered) existing.metered = true;
        }
      }
      roomModelEntries.push({ id, ...(info ?? {}) });
    }
  }
  const roomMusicModels = roomModelEntries.filter(entry => entry.kind === "music").map(entry => entry.id);
  const cachedModelEntries = (configuredProvider?.models ?? []).map(id => ({
    id,
    ...(roomModelInfo.get(id) ?? {}),
  }));
  const cachedMusicModels = ai?.mode === "room"
    ? cachedModelEntries.filter(entry => entry.kind === "music").map(entry => entry.id) : filterMusicModels(cachedModelEntries);
  const configuredModel = defaultModel(ai?.model ?? "", explicitCompositionTask, roomModelInfo);
  const [models, setModels] = useState<string[]>([]);
  const [modelEntries, setModelEntries] = useState<MusicModelEntry[]>([]);
  const modelOptions = [...new Set([
    ...(configuredModel ? [configuredModel] : []),
    ...models,
    ...roomMusicModels,
    ...cachedMusicModels,
  ])];
  const [model, setModel] = useState(() => configuredModel || modelOptions[0] || "");
  const [busy, setBusy] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [message, setMessage] = useState<string | MistlOriginNotAllowedError>("");
  const [structure, setStructure] = useState<unknown>();
  const [progress, setProgress] = useState<AiSongProgress>();
  const activeRequestId = useRef<string>();
  const generation = useRef(0);
  const editedModel = useRef(false);
  const configured = !!ai;
  const allowed = hasAiConsent(data, "composition");
  const fallbackOptionsKey = [...new Set([...roomMusicModels, ...cachedMusicModels])].join("\0");
  const modelOptionsKey = modelOptions.join("\0");
  const metered = (id: string) => roomModelInfo.get(id)?.metered === true || modelEntries.some(entry => entry.id === id && entry.metered === true);
  useEffect(() => {
    const receive = (event: AiSongProgressEvent, sender: chrome.runtime.MessageSender) => {
      if (sender.id !== chrome.runtime.id || sender.tab || sender.url !== chrome.runtime.getURL("offscreen.html")
        || event?.target !== "dashboard" || event.type !== "ai-song-progress" || event.requestId !== activeRequestId.current) return;
      const value = event.progress;
      if (!value || !["polling", "downloading", "completed"].includes(value.stage)
        || !Number.isSafeInteger(value.bytesReceived) || value.bytesReceived < 0) return;
      setProgress({ stage: value.stage, bytesReceived: value.bytesReceived,
        ...(typeof value.progress === "number" && Number.isFinite(value.progress) ? { progress: value.progress } : {}) });
    };
    chrome.runtime.onMessage.addListener(receive);
    return () => chrome.runtime.onMessage.removeListener(receive);
  }, []);
  useEffect(() => {
    editedModel.current = false;
    setModels([]);
    setModelEntries([]);
    const fallback = fallbackOptionsKey ? fallbackOptionsKey.split("\0")[0] : "";
    setModel(configuredModel || fallback);
  }, [ai?.mode, ai?.baseUrl, ai?.roomId, ai?.model, explicitCompositionTask]);
  useEffect(() => {
    if (!editedModel.current && configuredModel && !model) {
      setModel(configuredModel);
      return;
    }
    if (modelOptions.length > 0 && (!model || !modelOptions.includes(model))) {
      setModel(modelOptions[0]);
      return;
    }
    if (modelOptions.length === 0 && model) {
      setModel("");
    }
  }, [configuredModel, model, modelOptionsKey]);
  const send = async (request: SongRequest, expectedGeneration?: number): Promise<boolean> => {
    setMessage(""); setStructure(undefined);
    try {
      const reply: SongReply | undefined = await chrome.runtime.sendMessage({ target: "background", ...request });
      if (expectedGeneration !== undefined && expectedGeneration !== generation.current) return false;
      if (!reply?.ok) {
        if (reply?.code === MISTL_ORIGIN_NOT_ALLOWED) {
          setMessage(new MistlOriginNotAllowedError());
          return false;
        }
        setStructure(reply?.structure);
        throw new Error(formatAiError(aiErrorFromCode(reply?.code), reply?.error || undefined));
      }
      if (reply.models) {
        setModels(reply.models);
        setModelEntries(reply.modelEntries ?? []);
        setMessage(reply.models.length ? `${reply.models.length} 件の候補を取得しました。` : "作曲に使えるモデル候補が見つかりませんでした。");
      } else if (request.type === "ai-song-delete") setMessage("曲と音声を削除しました。");
      else if (request.type === "ai-song-rename") setMessage("曲名を変更しました。");
      else if (request.type === "ai-song-add-library") setMessage("ライブラリに追加しました。");
      else if (request.type === "ai-song-global-share") setMessage(request.globalShare ? "GLOBAL に公開しました。" : "GLOBAL の公開を停止しました。");
      else if (request.type === "ai-song-visibility") setMessage(request.visibility === "friends" ? "フレンドへの共有を有効にしました。" : "フレンドへの共有を停止しました。");
      return true;
    } catch (error) {
      if (expectedGeneration === undefined || expectedGeneration === generation.current) setMessage(formatMistaiError(undefined, MESSAGES_JA,
        error instanceof Error ? error.message : "処理に失敗しました。"));
      return false;
    }
  };
  // Another dashboard may change the connection while a dialog is open, so the approved destination is checked again before sending.
  const destinationKey = (ai: AiSettings | undefined) => ai ? aiTarget(ai) : "none";
  const stillApproved = async (approved: string, revision: string | undefined): Promise<boolean> => {
    const latest = await readLocal().catch(() => undefined);
    if (latest && hasAiConsent(latest, "composition") && destinationKey(resolveAiTarget(latest.settings, "composition")) === approved
      && latest.settings.ai.updatedAt === revision) return true;
    setMessage("確認中に接続先が変わったため送信しませんでした。もう一度お試しください。");
    return false;
  };
  const compose = async () => {
    if (!ai || !allowed || busy || !prompt.trim() || !model.trim()) return;
    const approvedKey = destinationKey(ai);
    const revision = data.settings.ai.updatedAt;
    const destination = ai.mode === "room" ? `AI Network ルーム ${ai.roomId}` : ai.baseUrl;
    if (!await confirmDialog({ title: "作曲しますか", description: metered(model.trim()) ? "従量課金モデルです。利用量に応じて料金がかかります。" : "料金がかかる場合があります。", confirmLabel: "送信して作曲する", sections: [
      { title: "送り先", items: [destination, `モデル ${model.trim()}`] },
      { title: "送る内容", items: [prompt.trim()] },
      { title: "目的", items: ["作曲のためにプロンプトを送ります。"] },
    ] })) return;
    if (!await stillApproved(approvedKey, revision)) return;
    const current = ++generation.current;
    const requestId = crypto.randomUUID();
    activeRequestId.current = requestId;
    setProgress(undefined);
    setBusy(true);
    const ok = await send({ type: "ai-song-compose", requestId, prompt: prompt.trim(), model: model.trim(), consentTarget: approvedKey, aiRevision: revision }, current);
    if (current === generation.current) {
      activeRequestId.current = undefined;
      setBusy(false);
      if (ok) setMessage("作った曲を保存しました。");
    }
  };
  const cancel = async () => {
    if (await send({ type: "ai-song-cancel" })) {
      ++generation.current; activeRequestId.current = undefined; setProgress(undefined); setBusy(false); setMessage("作曲をキャンセルしました。");
    }
  };
  const loadModels = async () => {
    if (!ai) return;
    const approvedKey = destinationKey(ai);
    const revision = data.settings.ai.updatedAt;
    const approved = ai.mode === "http" ? await confirmAiModels(ai.baseUrl) : await confirmDialog({
      title: "作曲モデルを取得しますか", confirmLabel: "取得する", sections: [
        { title: "送り先", items: [`AI Network ルーム ${ai.roomId}`] },
        { title: "目的", items: ["作曲に使えるモデル一覧を取得します。"] },
      ],
    });
    if (!approved || !await stillApproved(approvedKey, revision)) return;
    setLoadingModels(true);
    try { await send({ type: "ai-song-models", consentTarget: approvedKey, aiRevision: revision }); }
    finally { setLoadingModels(false); }
  };
  const songs = Object.values(data.aiSongs?.items ?? {}).sort((a, b) => b.createdAt - a.createdAt);
  const progressStage = progress && { polling: "作曲中", downloading: "音声を受信中", completed: "音声の受信が完了" }[progress.stage];
  const progressPercent = progress?.progress === undefined ? undefined
    : Math.round(Math.max(0, Math.min(100, progress.progress <= 1 ? progress.progress * 100 : progress.progress)));
  return <section class="ai-songs-page">
    <div class="panel ai-song-form">
      <p>作曲のたびに接続先で料金がかかる場合があります</p>
      <p>作った曲は、共有を選ぶまで自分だけが聴けます</p>
      <p class="description">曲ごとに「フレンドに共有」や「GLOBAL に公開 (匿名)」を選べます。</p>
      {!configured && <p>AI が未設定です。<button onClick={onSettings}>AI の設定を開く</button></p>}
      {configured && !allowed && <p>現在の接続先への AI 送信に同意してください。<button onClick={onSettings}>AI の設定を開く</button></p>}
      <label>作りたい曲のプロンプト<textarea maxLength={500} value={prompt} disabled={busy} onInput={event => setPrompt(event.currentTarget.value)} /></label>
      <div class="actions"><button disabled={busy} onClick={() => setPrompt(aiSongPreferencePrompt(data.library))}>自分の好みから作る</button><span class="description">{prompt.length} / 500</span></div>
      <label>作曲モデル<select value={model} disabled={busy || !modelOptions.length} onChange={event => { editedModel.current = true; setModel(event.currentTarget.value); }}>{!modelOptions.length && <option value="">作曲モデルを取得してください</option>}{modelOptions.map(item => <option key={item} value={item}>{item}{metered(item) ? " · 従量課金" : ""}</option>)}</select></label>
      {metered(model) && <p class="description">従量課金モデルです。利用量に応じて料金がかかります。</p>}
      <p id="ai-compose-help" class="description">{!allowed ? "作曲には現在の AI 接続先への送信に同意してください。" : !modelOptions.length ? "「作曲モデルを取得」で候補を取得するか、AI 設定で接続先を確認してください。" : !prompt.trim() || !model.trim() ? "プロンプトを入力し、作曲モデルを選択すると作曲できます。" : "作曲する前に、送るプロンプトを確認できます。"}</p>
      <div class="actions"><button aria-describedby="ai-compose-help" disabled={!allowed || busy || loadingModels} onClick={() => void loadModels()}>{loadingModels ? "モデルを取得中…" : "作曲モデルを取得"}</button><button class="filled" aria-describedby="ai-compose-help" disabled={!allowed || busy || loadingModels || !prompt.trim() || !model.trim()} onClick={() => void compose()}>{busy ? "作曲中…" : "作曲する"}</button>{busy && <button onClick={() => void cancel()}>キャンセル</button>}</div>
      <p role="status" aria-live="polite">{busy ? progress
        ? `${progressStage}${progressPercent !== undefined ? ` · ${progressPercent}%` : ""} · ${progress.bytesReceived.toLocaleString()} バイト受信`
        : "作曲中… 開始しています。" : loadingModels ? "作曲モデルを取得しています。"
        : message instanceof MistlOriginNotAllowedError ? <>{formatAiError(message)} <a href={MISTL_ORIGIN_HELP_HREF}>{localizedMessage("aiErrorOriginHelp")}</a></> : message}</p>
      {structure !== undefined && <details open><summary>応答の構造</summary><pre class="ai-song-structure">{typeof structure === "string" ? structure : JSON.stringify(structure, null, 2)}</pre></details>}
    </div>
    <div class="section-toolbar"><span>{songs.length} 曲</span></div>
    <div class="track-list">{songs.map(song => <AiSongRow key={song.id} song={song} backup={data.aiSongBackup?.[song.id]} pending={busy} sharingAllowed={hasAiConsent(data)} globalSharingAllowed={data.consent?.global === "share"} send={send}>{playlistAction(aiSongTrack(song))}</AiSongRow>)}</div>
    {!songs.length && <p class="empty panel">作った曲と、フレンドから届いた AI 曲をここに保存します。</p>}
    <GlobalAiSongs songs={data.consent?.global && data.consent.global !== "off" ? globalAiSongs : []} />
  </section>;
}
