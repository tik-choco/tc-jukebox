import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Track } from "../core/types";
import { hasAiConsent } from "../shared/ai-consent";
import { aiSongTrack } from "../shared/ai-songs";
import { aiSongPreferencePrompt } from "../shared/ai-song-prompt";
import type { LocalData } from "../shared/storage";
import { AiSongRow } from "./ai-songs-row";
import type { GlobalAiOffer } from "../shared/global-ai";
import { GlobalAiSongs } from "./global-ai-songs";

type SongRequest = { type: string; id?: string; title?: string; prompt?: string; model?: string; visibility?: "private" | "friends"; globalShare?: boolean };
type SongReply = { ok: boolean; error?: string; models?: string[]; structure?: unknown };
const musicModel = (model: string) => /lyria|music|song/i.test(model) ? model : "";

export function AiSongsPanel({ data, globalAiSongs = [], onSettings, playlistAction }: {
  data: LocalData;
  globalAiSongs?: GlobalAiOffer[];
  onSettings: () => void;
  playlistAction: (track: Track) => ComponentChildren;
}) {
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState(musicModel(data.settings.ai.model));
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [structure, setStructure] = useState<unknown>();
  const generation = useRef(0);
  const configured = data.settings.ai.mode !== "none";
  const allowed = hasAiConsent(data);
  useEffect(() => { setModels([]); setModel(musicModel(data.settings.ai.model)); }, [data.settings.ai.mode, data.settings.ai.baseUrl, data.settings.ai.roomId, data.settings.ai.model]);
  const send = async (request: SongRequest, expectedGeneration?: number): Promise<boolean> => {
    setMessage(""); setStructure(undefined);
    try {
      const reply: SongReply | undefined = await chrome.runtime.sendMessage({ target: "background", ...request });
      if (expectedGeneration !== undefined && expectedGeneration !== generation.current) return false;
      if (!reply?.ok) {
        setStructure(reply?.structure);
        throw new Error(reply?.error || "処理に失敗しました。");
      }
      if (reply.models) {
        setModels(reply.models);
        setMessage(reply.models.length ? `${reply.models.length} 件の候補を取得しました。` : "候補がありません。モデル名を入力できます。");
      }
      return true;
    } catch (error) {
      if (expectedGeneration === undefined || expectedGeneration === generation.current) setMessage(error instanceof Error ? error.message : "処理に失敗しました。");
      return false;
    }
  };
  const compose = async () => {
    if (!allowed || busy || !prompt.trim() || !model.trim()) return;
    const destination = data.settings.ai.mode === "room" ? `AI Network ルーム ${data.settings.ai.roomId}` : data.settings.ai.baseUrl;
    if (!window.confirm(`作曲しますか。料金がかかる場合があります。\n送り先 ${destination}\nモデル ${model.trim()}\n送るプロンプト\n${prompt.trim()}`)) return;
    const current = ++generation.current;
    setBusy(true);
    const ok = await send({ type: "ai-song-compose", prompt: prompt.trim(), model: model.trim() }, current);
    if (current === generation.current) {
      setBusy(false);
      if (ok) setMessage("作った曲を保存しました。");
    }
  };
  const cancel = async () => {
    if (await send({ type: "ai-song-cancel" })) {
      ++generation.current; setBusy(false); setMessage("作曲をキャンセルしました。");
    }
  };
  const songs = Object.values(data.aiSongs?.items ?? {}).sort((a, b) => b.createdAt - a.createdAt);
  return <section class="ai-songs-page">
    <div class="panel ai-song-form">
      <p>作曲のたびに接続先で料金がかかる場合があります</p>
      <p>作った曲は、共有を選ぶまで自分だけが聴けます</p>
      <p class="description">曲ごとに「フレンドに共有」や「GLOBAL に公開 (匿名)」を選べます。</p>
      {!configured && <p>AI が未設定です。<button onClick={onSettings}>AI の設定を開く</button></p>}
      {configured && !allowed && <p>現在の接続先への AI 送信に同意してください。<button onClick={onSettings}>AI の設定を開く</button></p>}
      <label>作りたい曲のプロンプト<textarea maxLength={500} value={prompt} disabled={busy} onInput={event => setPrompt(event.currentTarget.value)} /></label>
      <div class="actions"><button disabled={busy} onClick={() => setPrompt(aiSongPreferencePrompt(data.library))}>自分の好みから作る</button><span class="description">{prompt.length} / 500</span></div>
      <label>作曲モデル<input list="ai-song-models" maxLength={200} value={model} disabled={busy} onInput={event => setModel(event.currentTarget.value)} placeholder="モデル名を入力、または候補から選択" /></label>
      <datalist id="ai-song-models">{models.map(item => <option key={item} value={item} />)}</datalist>
      <div class="actions"><button disabled={!allowed || busy} onClick={() => void send({ type: "ai-song-models" })}>作曲モデルを取得</button><button class="primary" disabled={!allowed || busy || !prompt.trim() || !model.trim()} onClick={() => void compose()}>作曲する</button>{busy && <button onClick={() => void cancel()}>キャンセル</button>}</div>
      <p role="status" aria-live="polite">{busy ? "作曲中… 最大 5 分ほどお待ちください。" : message}</p>
      {structure !== undefined && <details open><summary>応答の構造</summary><pre class="ai-song-structure">{typeof structure === "string" ? structure : JSON.stringify(structure, null, 2)}</pre></details>}
    </div>
    <div class="section-toolbar"><span>{songs.length} 曲</span></div>
    <div class="track-list">{songs.map(song => <AiSongRow key={song.id} song={song} backup={data.aiSongBackup?.[song.id]} pending={busy} sharingAllowed={allowed} globalSharingAllowed={data.consent?.global === "share"} send={send}>{playlistAction(aiSongTrack(song))}</AiSongRow>)}</div>
    {!songs.length && <p class="empty panel">作った曲と、フレンドから届いた AI 曲をここに保存します。</p>}
    <GlobalAiSongs songs={data.consent?.global && data.consent.global !== "off" ? globalAiSongs : []} />
  </section>;
}
