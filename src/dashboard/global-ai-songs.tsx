import { useState } from "preact/hooks";
import type { GlobalAiOffer } from "../shared/global-ai";

function duration(seconds?: number): string {
  if (seconds === undefined) return "長さ不明";
  const value = Math.floor(seconds);
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

export function GlobalAiSongs({ songs }: { songs: GlobalAiOffer[] }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const send = async (type: "global-ai-preview" | "global-ai-hide", song: GlobalAiOffer) => {
    setBusy(true);
    setMessage(type === "global-ai-preview" ? "試聴の音声を取得しています…" : "");
    try {
      const reply = await chrome.runtime.sendMessage({ target: "background", type, peer: song.peer, gid: song.gid });
      if (!reply?.ok) throw new Error(reply?.error || "処理に失敗しました。");
      setMessage(type === "global-ai-preview" ? "試聴を開始しました。" : "この曲を隠しました。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "処理に失敗しました。");
    } finally { setBusy(false); }
  };
  return <section class="global-ai-songs panel" aria-labelledby="global-ai-heading">
    <h2 id="global-ai-heading">近くの人の AI 曲 (試聴のみ)</h2>
    <p class="description">匿名の相手が公開した AI 曲です。内容は確認されていません。保存やライブラリへの追加はできません。</p>
    {songs.length ? <div class="track-list">{songs.map(song => <article class="global-ai-song" key={`${song.peer}:${song.gid}`}>
      <h3>{song.title}</h3><p class="description">{duration(song.durationSec)}</p>
      <div class="actions"><button disabled={busy} onClick={() => void send("global-ai-preview", song)}>試聴</button><button disabled={busy} onClick={() => void send("global-ai-hide", song)}>この曲を隠す</button></div>
    </article>)}</div> : <p>試聴できる曲がありません。</p>}
    <p role="status" aria-live="polite">{message}</p>
  </section>;
}
