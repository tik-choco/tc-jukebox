import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { AiSong } from "../shared/ai-songs";
import { DEFAULT_MAX_PART_BYTES } from "@tik-choco/mistvault";

export function AiSongRow({ song, backup, pending, sharingAllowed, send, children }: {
  song: AiSong;
  backup?: { updatedAt: number; status: "synced" | "too-large" };
  pending: boolean;
  sharingAllowed: boolean;
  send: (request: { type: string; id?: string; title?: string; visibility?: "private" | "friends" }) => Promise<boolean>;
  children: ComponentChildren;
}) {
  const [title, setTitle] = useState(song.title);
  useEffect(() => setTitle(song.title), [song.title]);
  const backupLabel = song.bytes > DEFAULT_MAX_PART_BYTES || backup?.status === "too-large" ? "大きすぎて送れない・バックアップできません (ローカルに保存済み)"
    : backup?.status === "synced" && backup.updatedAt === song.updatedAt ? "同期済み" : "未同期";
  return <article class="panel ai-song-row">
    <h2>{song.title}</h2><p class="description">{song.source ? `フレンドの AI 曲 (${song.source.name}さん)` : "AI で作った曲"} ・ {(song.bytes / 1024 / 1024).toFixed(2)} MiB ・ {new Date(song.createdAt).toLocaleString("ja-JP")}</p>
    <p class="description">バックアップ {backupLabel}</p>
    <form onSubmit={event => { event.preventDefault(); void send({ type: "ai-song-rename", id: song.id, title }); }}>
      <label>曲名<input maxLength={80} value={title} disabled={pending} onInput={event => setTitle(event.currentTarget.value)} /></label><button disabled={pending || !title.trim() || title === song.title}>名前を変更</button>
    </form>
    <div class="actions"><button disabled={pending} onClick={() => void send({ type: "ai-song-play", id: song.id })}>再生</button><button disabled={pending} onClick={() => void send({ type: "ai-song-add-library", id: song.id })}>ライブラリに追加</button>{children}<button class="danger subtle" disabled={pending} onClick={() => { if (window.confirm(`「${song.title}」を削除しますか？`)) void send({ type: "ai-song-delete", id: song.id }); }}>削除</button></div>
    {!song.source && <label class="check"><input type="checkbox" checked={song.visibility === "friends"} disabled={pending || (!sharingAllowed && song.visibility !== "friends")} onChange={event => { const visibility = event.currentTarget.checked ? "friends" : "private"; event.currentTarget.checked = song.visibility === "friends"; void send({ type: "ai-song-visibility", id: song.id, visibility }); }} />フレンドに共有</label>}
    <p class="description">{song.visibility === "friends" ? (sharingAllowed ? "認証済みフレンドに共有します。" : "現在の接続先への AI 送信に同意するまで共有を停止しています。") : "自分だけが聴けます。"}{!song.source && "共有を解除すると今後の送信を止め、相手に取り消しを通知します。受信済みのデータを消せる保証はありません。"}</p>
  </article>;
}
