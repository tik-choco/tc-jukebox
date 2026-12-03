import { localizedMessage as t } from "../shared/localized-message";
import type { Track } from "../core/types";
import { playlistTrackSnapshot } from "../shared/playlist-track";
import type { PlaylistSend } from "./playlist-picker";

export function QueueTrackActions(props: { pending: boolean; send: PlaylistSend } & ({ track: Track } | { tracks: readonly Track[]; title: string })) {
  const { pending, send } = props;
  const title = "track" in props ? props.track.title : props.title;
  const enqueue = (next: boolean) => {
    const tracks = ("track" in props ? [props.track] : props.tracks).map(playlistTrackSnapshot);
    return send({ type: "queue-add", tracks, ...(next ? { next } : {}) }, next ? t("queuePlayNextStatus") : t("queueAddedStatus"));
  };
  return <div class="queue-track-actions" role="group" aria-label={t("queueTrackActions").replace("$1", () => title)}>
    <button class="text" type="button" disabled={pending} onClick={() => void enqueue(true)}>{t("queuePlayNext")}</button>
    <button class="text" type="button" disabled={pending} onClick={() => void enqueue(false)}>{t("queueAdd")}</button>
  </div>;
}
