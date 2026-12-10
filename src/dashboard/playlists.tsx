import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { LibraryEntry } from "../core/types";
import { playerTrackArtist } from "../shared/ai-songs";
import type { Playlist, PlaylistStore } from "../shared/playlists";
import type { LocalData } from "../shared/storage";
import type { PlaylistSend } from "./playlist-picker";
import { DELETE_UNDO_MS } from "./undo-delete";
import { QueueTrackActions } from "./queue-track-actions";
import { resolveSmartPlaylist } from "../shared/smart-playlists";
import type { SmartDefinition, SmartPlaylist, SmartPlaylistStore } from "../shared/smart-playlists";
import { SmartPlaylistDetail, SmartPlaylistEditor, SmartPlaylistUndo } from "./smart-playlists";
import { MoodPresets } from "./mood-presets";
import type { MoodPresetId } from "../shared/mood-presets";
import { TextPlaylistCreator, TextPlaylistEntry } from "./text-playlist";
import type { TextPlaylistData } from "./text-playlist";

function displayName(playlist: Playlist): string { return playlist.name || t("playlistPickerUntitled"); }
function duration(playlist: Playlist): string {
  const seconds = playlist.tracks.reduce((sum, track) => sum + (track.durationSec ?? 0), 0);
  return t("playlists1Min2Sec", Math.floor(seconds / 60), Math.floor(seconds % 60));
}

export function PlaylistsPanel({ playlists, smartPlaylists, readErrors, library = [], pending, send, following = false, presetRadioAvailable = {}, openLibrary, textPlaylist }: {
  playlists: PlaylistStore;
  smartPlaylists?: SmartPlaylistStore;
  readErrors?: LocalData["playlistReadErrors"];
  library?: LibraryEntry[];
  pending: boolean;
  send: PlaylistSend;
  /** Set while following a listen-together host; mood presets then cannot start playback. */
  following?: boolean;
  /** Whether each preset has enough radio candidates (canStartRadio); missing means it cannot start. */
  presetRadioAvailable?: Partial<Record<MoodPresetId, boolean>>;
  openLibrary?: () => void;
  /** AI data for creating a playlist from text. Omitted, the entry is not shown. */
  textPlaylist?: { data: TextPlaylistData; onSettings: () => void };
}) {
  const [selected, setSelected] = useState<{ id: string; smart: boolean }>();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [creatingSmart, setCreatingSmart] = useState(false);
  const [creatingText, setCreatingText] = useState(false);
  const [notice, setNotice] = useState("");
  // A new smart playlist may start from a mood preset; the editor key makes each opening start afresh.
  const [smartInitial, setSmartInitial] = useState<{ key: number; initial?: { name: string; definition: Readonly<SmartDefinition> } }>({ key: 0 });
  const openSmartEditor = (initial?: { name: string; definition: Readonly<SmartDefinition> }) => {
    setSmartInitial(current => ({ key: current.key + 1, initial }));
    setCreatingSmart(true);
    setCreating(false);
  };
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
    <div class="section-toolbar"><span>{items.length}{t("playlistsPlaylists")}</span><div class="actions">{!creating && <button class={playlist ? undefined : "filled"} disabled={pending || ordinaryLimit || !!readErrors?.playlists} aria-describedby={readErrors?.playlists ? "playlist-read-error" : ordinaryLimit ? "playlist-limit" : undefined} onClick={() => { setCreating(true); setCreatingSmart(false); }}>{t("playlistPickerNewPlaylist")}</button>}
      {!creatingSmart && <button class="tonal" disabled={pending || smartLimit || !!readErrors?.smartPlaylistsV1} aria-describedby={readErrors?.smartPlaylistsV1 ? "smart-playlist-read-error" : smartLimit ? "smart-playlist-limit" : undefined} onClick={() => openSmartEditor()}>{t("playlistsCreateSmartPlaylist")}</button>}</div></div>
    {readErrors?.playlists && <p class="status-error" role="alert" id="playlist-read-error">{readErrors.playlists}</p>}
    {readErrors?.smartPlaylistsV1 && <p class="status-error" role="alert" id="smart-playlist-read-error">{readErrors.smartPlaylistsV1}</p>}
    {ordinaryLimit && <p class="description" id="playlist-limit">{t("playlistsYouCanCreateUpTo200Playlists")}</p>}
    {smartLimit && <p class="description" id="smart-playlist-limit">{t("playlistsYouCanCreateUpTo200SmartPlaylists")}</p>}
    {undo && <div class="playlist-undo snackbar" role="status" aria-live="polite"><span class="snackbar-message">{t("playlistsDeleted", displayName(undo.playlist))}</span><button class="text" disabled={pending || (undo.deletedAt ?? playlists.deleted[undo.playlist.id]) === undefined} onClick={async () => {
      if (await send({ type: "playlist-restore", playlist: undo.playlist, deletedAt: undo.deletedAt ?? playlists.deleted[undo.playlist.id] }, t("playlistsPlaylistRestored"))) setUndoEntries(entries => entries.filter(entry => entry !== undo));
    }}>{t("overlayUndo")}</button></div>}
    <SmartPlaylistUndo store={smartPlaylists} entry={smartUndo[0]} pending={pending} send={send} dismissed={() => setSmartUndo(entries => entries.slice(1))} />
    {notice && <p class="description" role="status">{notice}</p>}
    {creatingText && textPlaylist && !playlist && !smartPlaylist && <TextPlaylistCreator data={textPlaylist.data} onSettings={textPlaylist.onSettings}
      close={() => setCreatingText(false)} onSaved={(message, id) => { setCreatingText(false); setNotice(message); setSelected({ id, smart: false }); }} />}
    {textPlaylist && !creatingText && !smartPlaylist && !playlist && !creating && !creatingSmart && <TextPlaylistEntry data={textPlaylist.data}
      pending={pending || ordinaryLimit || !!readErrors?.playlists} open={() => { setCreatingText(true); setNotice(""); }} />}
    {!smartPlaylist && !playlist && !creating && !creatingSmart && !creatingText && <MoodPresets library={library} pending={pending} following={following} radioAvailable={presetRadioAvailable} send={send}
      edit={openSmartEditor} openLibrary={openLibrary}
      editBlockedBy={readErrors?.smartPlaylistsV1 ? "smart-playlist-read-error" : smartLimit ? "smart-playlist-limit" : undefined} />}
    {creatingSmart && !readErrors?.smartPlaylistsV1 && <SmartPlaylistEditor key={smartInitial.key} initial={smartInitial.initial} pending={pending} send={send} close={() => setCreatingSmart(false)} />}
    {creating && !readErrors?.playlists && <form class="panel playlist-form" onSubmit={async event => {
      event.preventDefault();
      if (await send({ type: "playlist-create", name }, t("playlistPickerCreated"))) { setCreating(false); setName(""); }
    }}>
      <label>{t("playlistPickerPlaylistName")}<input autoFocus maxLength={80} value={name} disabled={pending} onInput={event => setName(event.currentTarget.value)} /></label>
      <div class="actions"><button class="filled" disabled={pending}>{t("mixesCreate")}</button><button type="button" disabled={pending} onClick={() => setCreating(false)}>{t("commonCancel")}</button></div>
    </form>}
    {smartPlaylist ? <SmartPlaylistDetail key={smartPlaylist.id} playlist={smartPlaylist} library={library} pending={pending} send={send} back={() => setSelected(undefined)} deleted={(snapshot, deletedAt) => { setSmartUndo(entries => [...entries, { playlist: snapshot, deletedAt }]); setSelected(undefined); }} />
      : playlist ? <PlaylistDetail key={playlist.id} playlist={playlist} pending={pending} send={send} back={() => setSelected(undefined)} deleted={(snapshot, deletedAt) => { setUndoEntries(entries => [...entries, { playlist: snapshot, deletedAt }]); setSelected(undefined); }} /> : <div class="playlist-list">{items.map(({ item, smart, count, duration: length }) => <article class="panel playlist-card" key={`${smart ? "smart" : "ordinary"}:${item.id}`}>
      <button class="playlist-select" onClick={() => setSelected({ id: item.id, smart })}><strong>{item.name || t("playlistPickerUntitled")}{smart && <span class="smart-label">{t("homeSmartPlaylist")}</span>}</strong><span>{count}{t("mixesTracks")}{smart ? t("playlistsPrivate") : length}</span><span>{t("playlistsUpdated")}{new Date(item.updatedAt).toLocaleString(localizedLanguage())}</span></button>
    </article>)}</div>}
    {!items.length && !readErrors && !creating && !creatingSmart && <p class="empty panel">{t("playlistsCreateAPlaylistToKeepYourFavoriteTracks")}</p>}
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
    if (await send({ type: "playlist-reorder", id: playlist.id, from, to }, t("playlistsTrackOrderUpdated"))) {
      setAnnouncement(t("playlistsMoved1ToPosition2", playlist.tracks[from].title, to + 1));
    } else focusAfterMove.current = undefined;
  };
  return <section class="playlist-detail">
    <button class="text" onClick={back}>{t("playlistsBackToList")}</button>
    <h2>{displayName(playlist)}</h2>
    <p class="description">{playlist.tracks.length}{t("mixesTracks")}{duration(playlist)}</p>
    <form class="panel playlist-form" onSubmit={event => { event.preventDefault(); void send({ type: "playlist-update", id: playlist.id, name, description }, t("playlistsPlaylistUpdated")); }}>
      <label>{t("playlistPickerPlaylistName")}<input maxLength={80} value={name} disabled={pending} onInput={event => setName(event.currentTarget.value)} /></label>
      <label>{t("playlistsDescription")}<textarea maxLength={300} value={description} disabled={pending} onInput={event => setDescription(event.currentTarget.value)} /></label>
      <button disabled={pending}>{t("playlistsSaveNameAndDescription")}</button>
    </form>
    <div class="actions">
      <button class="filled" disabled={pending || !playlist.tracks.length} aria-describedby={!playlist.tracks.length ? "playlist-play-help" : undefined} onClick={() => void send({ type: "play", source: `playlist:${playlist.id}` }, t("popupPlaylistStarted"))}>{t("playlistsPlayPlaylist")}</button>
      <button class="tonal" disabled={pending || !playlist.tracks.length} aria-describedby={!playlist.tracks.length ? "playlist-play-help" : undefined} onClick={() => void send({ type: "play", source: `playlist:${playlist.id}`, shuffle: true }, t("playlistsShufflePlaybackStarted"))}>{t("playlistsShufflePlay")}</button>
      <button disabled={pending} onClick={() => void send({ type: "playlist-duplicate", id: playlist.id }, t("playlistsPlaylistDuplicated"))}>{t("appearanceSettingsDuplicate")}</button>
      <button class="danger text" disabled={pending} onClick={() => void send({ type: "playlist-delete", id: playlist.id }, t("playlistsPlaylistDeleted"), result => deleted(result.playlist ?? playlist, result.deletedAt))}>{t("playlistsDeletePlaylist")}</button>
    </div>
    {playlist.tracks.length ? <p class="description">{t("playlistsDragToReorderTracksOrFocusATrack")}</p>
      : <p class="description" id="playlist-play-help">{t("playlistsAddTracksFromYourLibraryOrAnotherSource")}</p>}
    <p role="status" aria-live="polite">{announcement}</p>
    <ol class="playlist-tracks" ref={list}>{playlist.tracks.map((track, index) => <li class="panel state-layer" key={track.id} draggable={!pending}
      onDragStart={event => { dragging.current = index; event.currentTarget.dataset.dragging = "true"; event.dataTransfer?.setData("text/plain", String(index)); }}
      onDragEnd={event => { dragging.current = undefined; delete event.currentTarget.dataset.dragging; }}
      onDragOver={event => event.preventDefault()}
      onDrop={event => { event.preventDefault(); if (dragging.current !== undefined) void move(dragging.current, index); dragging.current = undefined; }}>
      <button class="playlist-drag" aria-label={t("playlistsReorder1", track.title)} disabled={pending} onKeyDown={event => {
        if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault(); void move(index, index + (event.key === "ArrowUp" ? -1 : 1));
        }
      }}>↕</button>
      <span class="playlist-track-title">{track.title}<span class="description">{playerTrackArtist(track)}</span></span>
      <div class="actions"><button disabled={pending} onClick={() => void send({ type: "play", source: `playlist:${playlist.id}`, index }, t("dashboardPlaybackStarted"))}>{t("playlistsPlayFromThisTrack")}</button>
        <button class="danger text" disabled={pending} aria-label={t("playlistsRemove1FromPlaylist", track.title)} onClick={() => void send({ type: "playlist-remove", id: playlist.id, index }, t("dashboardDeletedTrack"))}>{t("dashboardDelete")}</button></div>
      <QueueTrackActions track={track} pending={pending} send={send} />
    </li>)}</ol>
  </section>;
}
