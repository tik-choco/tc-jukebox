import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { LibraryEntry } from "../core/types";
import type { Playlist, PlaylistStore } from "../shared/playlists";
import type { LocalData } from "../shared/storage";
import type { PlaylistSend } from "./playlist-picker";
import { DELETE_UNDO_MS } from "./undo-delete";
import { QueueTrackActions } from "./queue-track-actions";
import { resolveSmartPlaylist } from "../shared/smart-playlists";
import type { SmartPlaylist, SmartPlaylistStore } from "../shared/smart-playlists";
import { SmartPlaylistDetail, SmartPlaylistEditor, SmartPlaylistUndo } from "./smart-playlists";

function displayName(playlist: Playlist): string { return playlist.name || "無題のプレイリスト"; }
function duration(playlist: Playlist): string {
  const seconds = playlist.tracks.reduce((sum, track) => sum + (track.durationSec ?? 0), 0);
  return `${Math.floor(seconds / 60)} 分 ${Math.floor(seconds % 60)} 秒`;
}

export function PlaylistsPanel({ playlists, smartPlaylists, readErrors, library = [], pending, send }: {
  playlists: PlaylistStore;
  smartPlaylists?: SmartPlaylistStore;
  readErrors?: LocalData["playlistReadErrors"];
  library?: LibraryEntry[];
  pending: boolean;
  send: PlaylistSend;
}) {
  const [selected, setSelected] = useState<{ id: string; smart: boolean }>();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [creatingSmart, setCreatingSmart] = useState(false);
  const [smartUndo, setSmartUndo] = useState<{ playlist: SmartPlaylist; deletedAt?: number }[]>([]);
  const [undoEntries, setUndoEntries] = useState<{ playlist: Playlist; deletedAt?: number }[]>([]);
  const undo = undoEntries[0];
  const undoTimer = useRef<ReturnType<typeof setTimeout>>();
  const items = useMemo(() => [
    ...Object.values(playlists.items).map(item => ({ item, smart: false as const, count: item.tracks.length, duration: duration(item) })),
    ...Object.values(smartPlaylists?.items ?? {}).map(item => ({ item, smart: true as const, count: resolveSmartPlaylist(item, library).length, duration: "" })),
  ].sort((a, b) => b.item.updatedAt - a.item.updatedAt), [playlists, smartPlaylists, library]);
  const playlist = selected && !selected.smart ? playlists.items[selected.id] : undefined;
  const smartPlaylist = selected?.smart ? smartPlaylists?.items[selected.id] : undefined;
  const ordinaryLimit = Object.keys(playlists.items).length >= 200;
  const smartLimit = Object.keys(smartPlaylists?.items ?? {}).length >= 200;
  useEffect(() => () => {
    clearTimeout(undoTimer.current);
    undoTimer.current = undefined;
  }, [undo]);
  useEffect(() => {
    if (!undo || pending || undoTimer.current !== undefined) return;
    undoTimer.current = setTimeout(() => setUndoEntries(entries => entries.filter(entry => entry !== undo)), DELETE_UNDO_MS);
  }, [undo, pending]);
  return <div class="playlists-page">
    <div class="section-toolbar"><span>{items.length} 件のプレイリスト</span><div class="actions">{!creating && <button class={playlist ? undefined : "filled"} disabled={pending || ordinaryLimit || !!readErrors?.playlists} aria-describedby={readErrors?.playlists ? "playlist-read-error" : ordinaryLimit ? "playlist-limit" : undefined} onClick={() => { setCreating(true); setCreatingSmart(false); }}>新しいプレイリスト</button>}
      {!creatingSmart && <button class="tonal" disabled={pending || smartLimit || !!readErrors?.smartPlaylistsV1} aria-describedby={readErrors?.smartPlaylistsV1 ? "smart-playlist-read-error" : smartLimit ? "smart-playlist-limit" : undefined} onClick={() => { setCreatingSmart(true); setCreating(false); }}>スマートプレイリストを作成</button>}</div></div>
    {readErrors?.playlists && <p class="status-error" role="alert" id="playlist-read-error">{readErrors.playlists}</p>}
    {readErrors?.smartPlaylistsV1 && <p class="status-error" role="alert" id="smart-playlist-read-error">{readErrors.smartPlaylistsV1}</p>}
    {ordinaryLimit && <p class="description" id="playlist-limit">プレイリストは 200 件まで作成できます。</p>}
    {smartLimit && <p class="description" id="smart-playlist-limit">スマートプレイリストは 200 件まで作成できます。</p>}
    {undo && <div class="playlist-undo snackbar" role="status" aria-live="polite"><span class="snackbar-message">「{displayName(undo.playlist)}」を削除しました。</span><button class="text" disabled={pending || (undo.deletedAt ?? playlists.deleted[undo.playlist.id]) === undefined} onClick={async () => {
      if (await send({ type: "playlist-restore", playlist: undo.playlist, deletedAt: undo.deletedAt ?? playlists.deleted[undo.playlist.id] }, "プレイリストを元に戻しました。")) setUndoEntries(entries => entries.filter(entry => entry !== undo));
    }}>元に戻す</button></div>}
    <SmartPlaylistUndo store={smartPlaylists} entry={smartUndo[0]} pending={pending} send={send} dismissed={() => setSmartUndo(entries => entries.slice(1))} />
    {creatingSmart && !readErrors?.smartPlaylistsV1 && <SmartPlaylistEditor pending={pending} send={send} close={() => setCreatingSmart(false)} />}
    {creating && !readErrors?.playlists && <form class="panel playlist-form" onSubmit={async event => {
      event.preventDefault();
      if (await send({ type: "playlist-create", name }, "プレイリストを作成しました。")) { setCreating(false); setName(""); }
    }}>
      <label>プレイリスト名<input autoFocus maxLength={80} value={name} disabled={pending} onInput={event => setName(event.currentTarget.value)} /></label>
      <div class="actions"><button class="filled" disabled={pending}>作成</button><button type="button" disabled={pending} onClick={() => setCreating(false)}>キャンセル</button></div>
    </form>}
    {smartPlaylist ? <SmartPlaylistDetail key={smartPlaylist.id} playlist={smartPlaylist} library={library} pending={pending} send={send} back={() => setSelected(undefined)} deleted={(snapshot, deletedAt) => { setSmartUndo(entries => [...entries, { playlist: snapshot, deletedAt }]); setSelected(undefined); }} />
      : playlist ? <PlaylistDetail key={playlist.id} playlist={playlist} pending={pending} send={send} back={() => setSelected(undefined)} deleted={(snapshot, deletedAt) => { setUndoEntries(entries => [...entries, { playlist: snapshot, deletedAt }]); setSelected(undefined); }} /> : <div class="playlist-list">{items.map(({ item, smart, count, duration: length }) => <article class="panel playlist-card" key={`${smart ? "smart" : "ordinary"}:${item.id}`}>
      <button class="playlist-select" onClick={() => setSelected({ id: item.id, smart })}><strong>{item.name || "無題のプレイリスト"}{smart && <span class="smart-label">スマート</span>}</strong><span>{count} 曲 ・ {smart ? "自分だけ" : length}</span><span>更新 {new Date(item.updatedAt).toLocaleString("ja-JP")}</span></button>
    </article>)}</div>}
    {!items.length && !readErrors && !creating && !creatingSmart && <p class="empty panel">プレイリストを作成して、好きな曲をまとめられます。</p>}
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
