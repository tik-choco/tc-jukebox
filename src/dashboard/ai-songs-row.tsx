import { confirmDialog } from "../shared/confirm-dialog";
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { AiSong } from "../shared/ai-songs";
import { DEFAULT_MAX_PART_BYTES } from "@tik-choco/mistvault";
import { MAX_GLOBAL_AI_SONG_BYTES } from "../shared/global-ai";

export function AiSongRow({ song, backup, pending, sharingAllowed, globalSharingAllowed, send, children }: {
  song: AiSong;
  backup?: { updatedAt: number; status: "synced" | "too-large" };
  pending: boolean;
  sharingAllowed: boolean;
  globalSharingAllowed: boolean;
  send: (request: { type: string; id?: string; title?: string; visibility?: "private" | "friends"; globalShare?: boolean }) => Promise<boolean>;
  children: ComponentChildren;
}) {
  const [title, setTitle] = useState(song.title);
  const globalTooLarge = song.bytes > MAX_GLOBAL_AI_SONG_BYTES;
  useEffect(() => setTitle(song.title), [song.title]);
  const backupLabel = song.bytes > DEFAULT_MAX_PART_BYTES || backup?.status === "too-large" ? "大きすぎて送れない・バックアップできません (ローカルに保存済み)"
    : backup?.status === "synced" && backup.updatedAt === song.updatedAt ? "同期済み" : "未同期";
  return <article class="panel ai-song-row">
    <h2>{song.title}</h2><p class="description">{song.source ? `フレンドの AI 曲 (${song.source.name}さん)` : "AI で作った曲"} ・ {(song.bytes / 1024 / 1024).toFixed(2)} MiB ・ {new Date(song.createdAt).toLocaleString("ja-JP")}</p>
    <p class="description">バックアップ {backupLabel}</p>
    <form onSubmit={event => { event.preventDefault(); void send({ type: "ai-song-rename", id: song.id, title }); }}>
      <label>曲名<input maxLength={80} value={title} disabled={pending} onInput={event => setTitle(event.currentTarget.value)} /></label><button disabled={pending || !title.trim() || title === song.title}>名前を変更</button>
    </form>
    <div class="actions"><button disabled={pending} onClick={() => void send({ type: "ai-song-play", id: song.id })}>再生</button><button disabled={pending} onClick={() => void send({ type: "ai-song-add-library", id: song.id })}>ライブラリに追加</button>{children}<button class="danger subtle" disabled={pending} onClick={async () => { if (await confirmDialog({ title: `「${song.title}」を削除しますか`, description: "音声も削除します。この操作は元に戻せません。", confirmLabel: "削除する", danger: true })) void send({ type: "ai-song-delete", id: song.id }); }}>削除</button></div>
    {!song.source && <label class="toggle-row"><input type="checkbox" role="switch" checked={song.visibility === "friends"} disabled={pending || (!sharingAllowed && song.visibility !== "friends")} onChange={event => { const visibility = event.currentTarget.checked ? "friends" : "private"; event.currentTarget.checked = song.visibility === "friends"; void send({ type: "ai-song-visibility", id: song.id, visibility }); }} />フレンドに共有</label>}
    {!song.source && <>
      <label class="toggle-row"><input type="checkbox" role="switch" aria-describedby={`global-share-help-${song.id}`} checked={song.globalShare === true} disabled={!song.globalShare && (pending || !globalSharingAllowed || globalTooLarge)} onChange={async event => {
        const globalShare = event.currentTarget.checked;
        event.currentTarget.checked = song.globalShare === true;
        if (globalShare && !await confirmDialog({ title: "GLOBAL に公開しますか", confirmLabel: "公開する", sections: [
          { title: "送り先と送る内容", items: ["曲名と音声が、匿名の不特定の相手に送られます。プロンプトやモデル名は送りません。"] },
          { title: "公開すると", items: ["受け取った人は録音・保存できるため、公開をやめても回収はできません。", "同じ音声を落とした人や、この曲を共有したフレンドは、あなたの GLOBAL 上の参加を見分けられる可能性があります。"] },
        ] })) return;
        void send({ type: "ai-song-global-share", id: song.id, globalShare });
      }} />GLOBAL に公開 (匿名)</label>
      <p id={`global-share-help-${song.id}`} class="description">{pending ? "処理の完了後に公開を変更できます。" : !globalSharingAllowed ? "GLOBAL の共有をオンにすると使えます。" : globalTooLarge ? "12 MiB を超える曲は GLOBAL に公開できません。" : "公開前に送る内容を確認できます。"}</p>
    </>}
    <p class="description">{song.visibility === "friends" ? (sharingAllowed ? "認証済みフレンドに共有します。" : "現在の接続先への AI 送信に同意するまで共有を停止しています。") : song.globalShare ? "フレンドへの共有はオフです。" : "自分だけが聴けます。"}{!song.source && "共有を解除すると今後の送信を止め、相手に取り消しを通知します。受信済みのデータを消せる保証はありません。"}</p>
  </article>;
}
