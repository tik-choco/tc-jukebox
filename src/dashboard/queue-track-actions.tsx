import type { Track } from "../core/types";
import type { PlaylistSend } from "./playlist-picker";

export function QueueTrackActions({ track, pending, send }: { track: Track; pending: boolean; send: PlaylistSend }) {
  return <div class="queue-track-actions" role="group" aria-label={`${track.title} のキュー操作`}>
    <button class="text" type="button" disabled={pending} onClick={() => void send({ type: "queue-add", tracks: [track], next: true }, "次に再生します。")}>次に再生</button>
    <button class="text" type="button" disabled={pending} onClick={() => void send({ type: "queue-add", tracks: [track] }, "キューに追加しました。")}>キューに追加</button>
  </div>;
}
