import type { Track } from "../core/types";
import { playlistTrackSnapshot } from "../shared/playlist-track";
import type { PlaylistSend } from "./playlist-picker";

export function QueueTrackActions(props: { pending: boolean; send: PlaylistSend } & ({ track: Track } | { tracks: readonly Track[]; title: string })) {
  const { pending, send } = props;
  const title = "track" in props ? props.track.title : props.title;
  const enqueue = (next: boolean) => {
    const tracks = ("track" in props ? [props.track] : props.tracks).map(playlistTrackSnapshot);
    return send({ type: "queue-add", tracks, ...(next ? { next } : {}) }, next ? "次に再生します。" : "キューに追加しました。");
  };
  return <div class="queue-track-actions" role="group" aria-label={`${title} のキュー操作`}>
    <button class="text" type="button" disabled={pending} onClick={() => void enqueue(true)}>次に再生</button>
    <button class="text" type="button" disabled={pending} onClick={() => void enqueue(false)}>キューに追加</button>
  </div>;
}
