import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { LibraryEntry } from "../core/types";
import { resolveSmartPlaylist } from "../shared/smart-playlists";
import type { SmartDefinition, SmartPlaylist, SmartPlaylistStore } from "../shared/smart-playlists";
import type { PlaylistSend } from "./playlist-picker";
import { QueueTrackActions } from "./queue-track-actions";
import { SmartRules } from "./smart-rules";
import { DELETE_UNDO_MS } from "./undo-delete";
import "./smart-playlists.css";

const initialDefinition = (): SmartDefinition => ({ mode: "and", rules: [{ field: "liked", value: true }], sort: "added-desc", limit: 100 });

export function SmartPlaylistEditor({ playlist, pending, send, close }: {
  playlist?: SmartPlaylist; pending: boolean; send: PlaylistSend; close: () => void;
}) {
  const [name, setName] = useState(playlist?.name ?? "");
  const [definition, setDefinition] = useState<SmartDefinition>(() => structuredClone(playlist?.definition ?? initialDefinition()));
  return <form class="panel playlist-form smart-playlist-editor" onSubmit={async event => {
    event.preventDefault();
    const message = playlist ? { type: "smart-playlist-update" as const, id: playlist.id, name, definition }
      : { type: "smart-playlist-create" as const, name, definition };
    if (await send(message, "スマートプレイリストを保存しました。")) close();
  }}>
    <h2>スマートプレイリストの条件</h2>
    <p class="description">条件に合う曲をライブラリから自動で選びます。公開範囲は自分だけです。</p>
    <label>プレイリスト名<input required autoFocus maxLength={80} value={name} disabled={pending} onInput={event => setName(event.currentTarget.value)} /></label>
    <label>条件の組み合わせ<select disabled={pending} value={definition.mode} onChange={event => setDefinition({ ...definition, mode: event.currentTarget.value as SmartDefinition["mode"] })}>
      <option value="and">全て満たす (AND)</option><option value="or">どれかを満たす (OR)</option>
    </select></label>
    <SmartRules rules={definition.rules} pending={pending} change={rules => setDefinition({ ...definition, rules })} />
    <div class="smart-sort-limit">
      <label>並び順<select disabled={pending} value={definition.sort} onChange={event => setDefinition({ ...definition, sort: event.currentTarget.value as SmartDefinition["sort"] })}>
        <option value="added-desc">追加日が新しい順</option><option value="added-asc">追加日が古い順</option>
        <option value="plays-desc">再生回数が多い順</option><option value="plays-asc">再生回数が少ない順</option><option value="random">ランダム</option>
      </select></label>
      <label>最大曲数<input required disabled={pending} type="number" min={1} max={500} value={definition.limit} onInput={event => setDefinition({ ...definition, limit: Number(event.currentTarget.value) })} /></label>
    </div>
    <div class="actions"><button class="filled" disabled={pending}>条件を保存</button><button type="button" disabled={pending} onClick={close}>キャンセル</button></div>
  </form>;
}

export function SmartPlaylistDetail({ playlist, library, pending, send, back, deleted }: {
  playlist: SmartPlaylist; library: LibraryEntry[]; pending: boolean; send: PlaylistSend;
  back: () => void; deleted: (playlist: SmartPlaylist, deletedAt?: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [visible, setVisible] = useState(50);
  const tracks = useMemo(() => resolveSmartPlaylist(playlist, library), [playlist, library]);
  return <section class="playlist-detail smart-playlist-detail">
    <button class="text" onClick={back}>一覧に戻る</button>
    <h2>{playlist.name || "無題のプレイリスト"}<span class="smart-label">スマート</span></h2>
    <p class="description">{tracks.length} 曲 ・ 自分だけ</p>
    <div class="actions">
      <button class="filled" disabled={pending || !tracks.length} onClick={() => void send({ type: "play", source: `smart-playlist:${playlist.id}` }, "スマートプレイリストの再生を開始しました。")}>プレイリストを再生</button>
      <button disabled={pending} onClick={() => setEditing(true)}>条件を編集</button>
      <button class="text danger" disabled={pending} onClick={() => void send({ type: "smart-playlist-delete", id: playlist.id }, "スマートプレイリストを削除しました。", result => deleted(result.smartPlaylist ?? playlist, result.deletedAt))}>プレイリストを削除</button>
    </div>
    {editing && <SmartPlaylistEditor key={playlist.updatedAt} playlist={playlist} pending={pending} send={send} close={() => setEditing(false)} />}
    {!tracks.length && <p class="empty panel">条件に合う曲がありません。</p>}
    <ol class="playlist-tracks">{tracks.slice(0, visible).map(track => <li class="panel" key={track.id}>
      <span class="playlist-track-title">{track.title}<span class="description">{track.artist}</span></span>
      <button disabled={pending} onClick={() => void send({ type: "play", source: `smart-playlist:${playlist.id}`, trackId: track.id }, "再生を開始しました。")}>この曲から再生</button>
      <QueueTrackActions track={track} pending={pending} send={send} />
    </li>)}</ol>
    {visible < tracks.length && <button onClick={() => setVisible(value => value + 50)}>さらに表示</button>}
  </section>;
}

export function SmartPlaylistUndo({ store, entry, pending, send, dismissed }: {
  store?: SmartPlaylistStore; entry?: { playlist: SmartPlaylist; deletedAt?: number }; pending: boolean;
  send: PlaylistSend; dismissed: () => void;
}) {
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    if (entry && !pending) timer.current = setTimeout(dismissed, DELETE_UNDO_MS);
    return () => clearTimeout(timer.current);
  }, [entry, pending]);
  if (!entry) return null;
  const deletedAt = entry.deletedAt ?? store?.deleted[entry.playlist.id];
  return <div class="playlist-undo snackbar" role="status" aria-live="polite"><span class="snackbar-message">「{entry.playlist.name || "無題のプレイリスト"}」を削除しました。</span>
    <button class="text" disabled={pending || deletedAt === undefined} onClick={async () => {
      if (deletedAt !== undefined && await send({ type: "smart-playlist-restore", playlist: entry.playlist, deletedAt }, "スマートプレイリストを元に戻しました。")) dismissed();
    }}>元に戻す</button>
  </div>;
}
