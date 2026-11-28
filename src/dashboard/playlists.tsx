import { useEffect, useRef, useState } from "preact/hooks";
import type { Playlist, PlaylistStore } from "../shared/playlists";
import type { PlaylistSend } from "./playlist-picker";
import { DELETE_UNDO_MS } from "./undo-delete";
import { QueueTrackActions } from "./queue-track-actions";

function displayName(playlist: Playlist): string { return playlist.name || "無題のプレイリスト"; }
function duration(playlist: Playlist): string {
  const seconds = playlist.tracks.reduce((sum, track) => sum + (track.durationSec ?? 0), 0);
  return `${Math.floor(seconds / 60)} 分 ${Math.floor(seconds % 60)} 秒`;
}

export function PlaylistsPanel({ playlists, pending, send }: {
  playlists: PlaylistStore;
  pending: boolean;
  send: PlaylistSend;
}) {
  const [selected, setSelected] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [undoEntries, setUndoEntries] = useState<{ playlist: Playlist; deletedAt?: number }[]>([]);
  const undo = undoEntries[0];
  const undoTimer = useRef<ReturnType<typeof setTimeout>>();
  const items = Object.values(playlists.items).sort((a, b) => b.updatedAt - a.updatedAt);
  const playlist = selected ? playlists.items[selected] : undefined;
  useEffect(() => () => {
    clearTimeout(undoTimer.current);
    undoTimer.current = undefined;
  }, [undo]);
  useEffect(() => {
    if (!undo || pending || undoTimer.current !== undefined) return;
    undoTimer.current = setTimeout(() => setUndoEntries(entries => entries.filter(entry => entry !== undo)), DELETE_UNDO_MS);
  }, [undo, pending]);
  return <div class="playlists-page">
    <div class="section-toolbar"><span>{items.length} 件のプレイリスト</span>{!creating && <button class={playlist ? undefined : "filled"} disabled={pending || items.length >= 200} aria-describedby={items.length >= 200 ? "playlist-limit" : undefined} onClick={() => setCreating(true)}>新しいプレイリスト</button>}</div>
    {items.length >= 200 && <p class="description" id="playlist-limit">プレイリストは 200 件まで作成できます。</p>}
    {undo && <div class="playlist-undo snackbar" role="status" aria-live="polite"><span class="snackbar-message">「{displayName(undo.playlist)}」を削除しました。</span><button class="text" disabled={pending || (undo.deletedAt ?? playlists.deleted[undo.playlist.id]) === undefined} onClick={async () => {
      if (await send({ type: "playlist-restore", playlist: undo.playlist, deletedAt: undo.deletedAt ?? playlists.deleted[undo.playlist.id] }, "プレイリストを元に戻しました。")) setUndoEntries(entries => entries.filter(entry => entry !== undo));
    }}>元に戻す</button></div>}
    {creating && <form class="panel playlist-form" onSubmit={async event => {
      event.preventDefault();
      if (await send({ type: "playlist-create", name }, "プレイリストを作成しました。")) { setCreating(false); setName(""); }
    }}>
      <label>プレイリスト名<input autoFocus maxLength={80} value={name} disabled={pending} onInput={event => setName(event.currentTarget.value)} /></label>
      <div class="actions"><button class="filled" disabled={pending}>作成</button><button type="button" disabled={pending} onClick={() => setCreating(false)}>キャンセル</button></div>
    </form>}
    {playlist ? <PlaylistDetail key={playlist.id} playlist={playlist} pending={pending} send={send} back={() => setSelected(undefined)} deleted={(snapshot, deletedAt) => { setUndoEntries(entries => [...entries, { playlist: snapshot, deletedAt }]); setSelected(undefined); }} /> : <div class="playlist-list">{items.map(item => <article class="panel playlist-card" key={item.id}>
      <button class="playlist-select" onClick={() => setSelected(item.id)}><strong>{displayName(item)}</strong><span>{item.tracks.length} 曲 ・ {duration(item)}</span><span>更新 {new Date(item.updatedAt).toLocaleString("ja-JP")}</span></button>
    </article>)}</div>}
    {!items.length && !creating && <p class="empty panel">プレイリストを作成して、好きな曲をまとめられます。</p>}
  </div>;
}

function PlaylistDetail({ playlist, pending, send, back, deleted }: {
  playlist: Playlist;
  pending: boolean;
  send: PlaylistSend;
  back: () => void;
  deleted: (playlist: Playlist, deletedAt?: number) => void;
}) {
  const [name, setName] = useState(playlist.name);
  const [description, setDescription] = useState(playlist.description ?? "");
  const [announcement, setAnnouncement] = useState("");
  const dragging = useRef<number>();
  const focusAfterMove = useRef<number>();
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => { setName(playlist.name); setDescription(playlist.description ?? ""); }, [playlist.name, playlist.description]);
  useEffect(() => {
    if (focusAfterMove.current === undefined) return;
    list.current?.children[focusAfterMove.current]?.querySelector<HTMLElement>(".playlist-drag")?.focus();
    focusAfterMove.current = undefined;
  }, [playlist.tracks]);
  const move = async (from: number, to: number) => {
    if (pending || to < 0 || to >= playlist.tracks.length || from === to) return;
    focusAfterMove.current = to;
    if (await send({ type: "playlist-reorder", id: playlist.id, from, to }, "曲順を変更しました。")) {
      setAnnouncement(`${playlist.tracks[from].title} を ${to + 1} 曲目に移動しました。`);
    } else focusAfterMove.current = undefined;
  };
  return <section class="playlist-detail">
    <button class="text" onClick={back}>一覧に戻る</button>
    <h2>{displayName(playlist)}</h2>
    <p class="description">{playlist.tracks.length} 曲 ・ {duration(playlist)}</p>
    <form class="panel playlist-form" onSubmit={event => { event.preventDefault(); void send({ type: "playlist-update", id: playlist.id, name, description }, "プレイリストを変更しました。"); }}>
      <label>プレイリスト名<input maxLength={80} value={name} disabled={pending} onInput={event => setName(event.currentTarget.value)} /></label>
      <label>説明<textarea maxLength={300} value={description} disabled={pending} onInput={event => setDescription(event.currentTarget.value)} /></label>
      <button disabled={pending}>名前と説明を保存</button>
    </form>
    <div class="actions">
      <button class="filled" disabled={pending || !playlist.tracks.length} aria-describedby={!playlist.tracks.length ? "playlist-play-help" : undefined} onClick={() => void send({ type: "play", source: `playlist:${playlist.id}` }, "プレイリストの再生を開始しました。")}>プレイリストを再生</button>
      <button class="tonal" disabled={pending || !playlist.tracks.length} aria-describedby={!playlist.tracks.length ? "playlist-play-help" : undefined} onClick={() => void send({ type: "play", source: `playlist:${playlist.id}`, shuffle: true }, "シャッフル再生を開始しました。")}>シャッフル再生</button>
      <button disabled={pending} onClick={() => void send({ type: "playlist-duplicate", id: playlist.id }, "プレイリストを複製しました。")}>複製</button>
      <button class="danger text" disabled={pending} onClick={() => void send({ type: "playlist-delete", id: playlist.id }, "プレイリストを削除しました。", result => deleted(result.playlist ?? playlist, result.deletedAt))}>プレイリストを削除</button>
    </div>
    {playlist.tracks.length ? <p class="description">曲順はドラッグ、または曲の「並べ替え」で Alt + ↑ / ↓ を押して変更できます。</p>
      : <p class="description" id="playlist-play-help">ライブラリなどから曲を追加すると再生できます。</p>}
    <p role="status" aria-live="polite">{announcement}</p>
    <ol class="playlist-tracks" ref={list}>{playlist.tracks.map((track, index) => <li class="panel state-layer" key={track.id} draggable={!pending}
      onDragStart={event => { dragging.current = index; event.currentTarget.dataset.dragging = "true"; event.dataTransfer?.setData("text/plain", String(index)); }}
      onDragEnd={event => { dragging.current = undefined; delete event.currentTarget.dataset.dragging; }}
      onDragOver={event => event.preventDefault()}
      onDrop={event => { event.preventDefault(); if (dragging.current !== undefined) void move(dragging.current, index); dragging.current = undefined; }}>
      <button class="playlist-drag" aria-label={`${track.title} を並べ替え`} disabled={pending} onKeyDown={event => {
        if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault(); void move(index, index + (event.key === "ArrowUp" ? -1 : 1));
        }
      }}>↕</button>
      <span class="playlist-track-title">{track.title}<span class="description">{track.artist}</span></span>
      <div class="actions"><button disabled={pending} onClick={() => void send({ type: "play", source: `playlist:${playlist.id}`, index }, "再生を開始しました。")}>この曲から再生</button>
        <button class="danger text" disabled={pending} aria-label={`${track.title} をプレイリストから削除`} onClick={() => void send({ type: "playlist-remove", id: playlist.id, index }, "曲を削除しました。")}>削除</button></div>
      <QueueTrackActions track={track} pending={pending} send={send} />
    </li>)}</ol>
  </section>;
}
