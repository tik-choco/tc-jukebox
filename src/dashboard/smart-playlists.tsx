import { localizedMessage as t } from "../shared/localized-message";
import { playerTrackArtist } from "../shared/ai-songs";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { LibraryEntry } from "../core/types";
import { resolveSmartPlaylist } from "../shared/smart-playlists";
import type { SmartDefinition, SmartPlaylist, SmartPlaylistStore } from "../shared/smart-playlists";
import type { PlaylistSend } from "./playlist-picker";
import { QueueTrackActions } from "./queue-track-actions";
import { AXIS_RANGE_ERROR_ID, SmartRules, axisRangeConflict } from "./smart-rules";
import { DELETE_UNDO_MS } from "./undo-delete";
import "./smart-playlists.css";

const initialDefinition = (): SmartDefinition => ({ mode: "and", rules: [{ field: "liked", value: true }], sort: "added-desc", limit: 100 });

/** `initial` prefills a new smart playlist, for example from a mood preset; the preset itself is never changed. */
export function SmartPlaylistEditor({ playlist, initial, pending, send, close }: {
  playlist?: SmartPlaylist; initial?: { name: string; definition: Readonly<SmartDefinition> };
  pending: boolean; send: PlaylistSend; close: () => void;
}) {
  const [name, setName] = useState(playlist?.name ?? initial?.name ?? "");
  const [definition, setDefinition] = useState<SmartDefinition>(() => structuredClone(playlist?.definition ?? initial?.definition ?? initialDefinition()));
  const [checked, setChecked] = useState(false);
  const invalidAxes = checked ? axisRangeConflict(definition.mode, definition.rules) : [];
  const rangeError = invalidAxes.length > 0;
  return <form class="panel playlist-form smart-playlist-editor" onSubmit={async event => {
    event.preventDefault();
    if (axisRangeConflict(definition.mode, definition.rules).length) { setChecked(true); return; }
    const message = playlist ? { type: "smart-playlist-update" as const, id: playlist.id, name, definition }
      : { type: "smart-playlist-create" as const, name, definition };
    if (await send(message, t("smartPlaylistsSmartPlaylistSaved"))) close();
  }}>
    <h2>{t("smartPlaylistsSmartPlaylistRules")}</h2>
    <p class="description">{t("smartPlaylistsTracksMatchingTheRulesAreSelectedAutomaticallyFrom")}</p>
    <label>{t("playlistPickerPlaylistName")}<input required autoFocus maxLength={80} value={name} disabled={pending} onInput={event => setName(event.currentTarget.value)} /></label>
    <label>{t("smartPlaylistsMatchRules")}<select disabled={pending} value={definition.mode} onChange={event => setDefinition({ ...definition, mode: event.currentTarget.value as SmartDefinition["mode"] })}>
      <option value="and">{t("smartPlaylistsMatchAllAND")}</option><option value="or">{t("smartPlaylistsMatchAnyOR")}</option>
    </select></label>
    <SmartRules rules={definition.rules} pending={pending} invalidAxes={invalidAxes} change={rules => setDefinition({ ...definition, rules })} />
    {rangeError && <p class="status-error" role="alert" id={AXIS_RANGE_ERROR_ID}>{t("smartRulesAxisRangeInvalid")}</p>}
    <div class="smart-sort-limit">
      <label>{t("smartPlaylistsSortOrder")}<select disabled={pending} value={definition.sort} onChange={event => setDefinition({ ...definition, sort: event.currentTarget.value as SmartDefinition["sort"] })}>
        <option value="added-desc">{t("smartPlaylistsRecentlyAddedFirst")}</option><option value="added-asc">{t("smartPlaylistsOldestAddedFirst")}</option>
        <option value="plays-desc">{t("smartPlaylistsMostPlayedFirst")}</option><option value="plays-asc">{t("smartPlaylistsLeastPlayedFirst")}</option><option value="random">{t("smartPlaylistsRandom")}</option>
      </select></label>
      <label>{t("smartPlaylistsMaximumTracks")}<input required disabled={pending} type="number" min={1} max={Math.max(500, playlist?.definition.limit ?? 0)} value={definition.limit} onInput={event => setDefinition({ ...definition, limit: Number(event.currentTarget.value) })} /></label>
    </div>
    <div class="actions"><button class="filled" disabled={pending} aria-describedby={rangeError ? AXIS_RANGE_ERROR_ID : undefined}>{t("smartPlaylistsSaveRules")}</button><button type="button" disabled={pending} onClick={close}>{t("commonCancel")}</button></div>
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
    <button class="text" onClick={back}>{t("playlistsBackToList")}</button>
    <h2>{playlist.name || t("playlistPickerUntitled")}<span class="smart-label">{t("homeSmartPlaylist")}</span></h2>
    <p class="description">{tracks.length}{t("smartPlaylistsTracksPrivate")}</p>
    <div class="actions">
      <button class="filled" disabled={pending || !tracks.length} onClick={() => void send({ type: "play", source: `smart-playlist:${playlist.id}` }, t("smartPlaylistsSmartPlaylistPlaybackStarted"))}>{t("playlistsPlayPlaylist")}</button>
      <button disabled={pending} onClick={() => setEditing(true)}>{t("smartPlaylistsEditRules")}</button>
      <button class="text danger" disabled={pending} onClick={() => void send({ type: "smart-playlist-delete", id: playlist.id }, t("smartPlaylistsSmartPlaylistDeleted"), result => deleted(result.smartPlaylist ?? playlist, result.deletedAt))}>{t("playlistsDeletePlaylist")}</button>
    </div>
    {editing && <SmartPlaylistEditor key={playlist.updatedAt} playlist={playlist} pending={pending} send={send} close={() => setEditing(false)} />}
    {!tracks.length && <p class="empty panel">{t("smartPlaylistsNoTracksMatchTheseRules")}</p>}
    <ol class="playlist-tracks">{tracks.slice(0, visible).map(track => <li class="panel" key={track.id}>
      <span class="playlist-track-title">{track.title}<span class="description">{playerTrackArtist(track)}</span></span>
      <button disabled={pending} onClick={() => void send({ type: "play", source: `smart-playlist:${playlist.id}`, trackId: track.id }, t("dashboardPlaybackStarted"))}>{t("playlistsPlayFromThisTrack")}</button>
      <QueueTrackActions track={track} pending={pending} send={send} />
    </li>)}</ol>
    {visible < tracks.length && <button onClick={() => setVisible(value => value + 50)}>{t("smartPlaylistsShowMore")}</button>}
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
  return <div class="playlist-undo snackbar" role="status" aria-live="polite"><span class="snackbar-message">{t("playlistsDeleted", entry.playlist.name || t("playlistPickerUntitled"))}</span>
    <button class="text" disabled={pending || deletedAt === undefined} onClick={async () => {
      if (deletedAt !== undefined && await send({ type: "smart-playlist-restore", playlist: entry.playlist, deletedAt }, t("smartPlaylistsSmartPlaylistRestored"))) dismissed();
    }}>{t("overlayUndo")}</button>
  </div>;
}
