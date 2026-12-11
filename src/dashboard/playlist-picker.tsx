import { localizedMessage as t } from "../shared/localized-message";
import { useEffect, useRef, useState } from "preact/hooks";
import { Plus } from "lucide";
import { Icon } from "../shared/icons";
import type { LibraryEntry, Track } from "../core/types";
import type { DashboardRequest } from "../shared/messages";
import { playlistContainsTrack } from "../shared/playlists";
import type { Playlist, PlaylistStore } from "../shared/playlists";
import { playlistTrackSnapshot } from "../shared/playlist-track";
import type { SmartPlaylist } from "../shared/smart-playlists";

type WithoutTarget<T> = T extends unknown ? Omit<T, "target"> : never;
export type PlaylistSend = (message: WithoutTarget<DashboardRequest>, success?: string, result?: (reply: { playlist?: Playlist; smartPlaylist?: SmartPlaylist; deletedAt?: number; stationName?: string }) => void) => Promise<boolean>;

export function PlaylistPicker({ track, playlists, library, pending, send }: {
  track: Track;
  playlists: PlaylistStore;
  library: LibraryEntry[];
  pending: boolean;
  send: PlaylistSend;
}) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>(".playlist-menu input, .playlist-menu button")?.focus();
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);
  return <div ref={root} class="playlist-picker" onKeyDown={event => {
    if (event.key === "Escape" && open) {
      event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus();
    }
  }}>
    <button class="text icon-label" type="button" ref={trigger} disabled={pending} aria-label={t("playlistPickerTitle")} aria-expanded={open} onClick={() => setOpen(value => !value)}><Icon icon={Plus} />{t("playlistPickerAddToPlaylist")}</button>
    {open && <div class="playlist-menu glass" role="group" aria-label={t("playlistPickerTitle")}>
      {Object.values(playlists.items).map(playlist => <label class="check" key={playlist.id}>
        <input type="checkbox" disabled={pending} checked={playlistContainsTrack(playlist.tracks, track, library)} onChange={event => {
          event.currentTarget.checked = playlistContainsTrack(playlist.tracks, track, library);
          void send({ type: "playlist-add", id: playlist.id, tracks: [playlistTrackSnapshot(track)] }, t("playlistPickerAdded"));
        }} />{playlist.name || t("playlistPickerUntitled")}
      </label>)}
      {!creating && <button class="tonal" type="button" disabled={pending || Object.keys(playlists.items).length >= 200} onClick={() => setCreating(true)}>{t("playlistPickerNewPlaylist")}</button>}
      {creating && <form onSubmit={async event => {
        event.preventDefault();
        if (await send({ type: "playlist-create", name, tracks: [playlistTrackSnapshot(track)] }, t("playlistPickerCreated"))) {
          setName(""); setCreating(false); setOpen(false); trigger.current?.focus();
        }
      }}>
        <label>{t("playlistPickerPlaylistName")}<input autoFocus maxLength={80} value={name} onInput={event => setName(event.currentTarget.value)} /></label>
        <button class="filled" disabled={pending} type="submit">{t("playlistPickerCreateAndAdd")}</button>
      </form>}
      <button class="text" type="button" onClick={() => { setOpen(false); trigger.current?.focus(); }}>{t("playlistPickerClose")}</button>
    </div>}
  </div>;
}
