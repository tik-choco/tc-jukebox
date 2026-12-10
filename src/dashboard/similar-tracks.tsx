import { localizedMessage as t } from "../shared/localized-message";
import { playerTrackArtist } from "../shared/ai-songs";
import { useEffect, useMemo, useRef } from "preact/hooks";
import { similarTracks } from "../core/similar";
import type { LibraryEntry, Recommendation, Track } from "../core/types";
import type { PlaylistSend } from "./playlist-picker";
import { QueueTrackActions } from "./queue-track-actions";

export function SimilarTracks({ reference, library, recommendations, pending, send, onClose }: {
  reference: Track;
  library: readonly LibraryEntry[];
  recommendations: readonly Recommendation[];
  pending: boolean;
  send: PlaylistSend;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const items = useMemo(() => similarTracks(reference, library, recommendations), [reference, library, recommendations]);
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.showModal();
    return () => {
      dialog.current?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return <dialog ref={dialog} class="confirm-dialog glass similar-tracks" aria-labelledby="similar-tracks-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <div class="section-toolbar"><h2 id="similar-tracks-title">{t("dashboardSimilar")}</h2><button class="text" type="button" onClick={onClose}>{t("playlistPickerClose")}</button></div>
    <p class="description">{reference.title}{t("similarTracksSimilarTracks")}{items.length}{t("friendsTrackCountSuffix")}</p>
    <div class="track-list">{items.map(item => <article key={item.track.id} class="panel track-row">
      <div class="track-content">
        <h3>{item.track.title}</h3><p class="artist">{playerTrackArtist(item.track)}</p>
        <div class="actions"><button class="tonal" type="button" disabled={pending} aria-label={t("homePlayCard", item.track.title)} onClick={() => void send({ type: "play", source: item.source, trackId: item.track.id }, t("dashboardPlaybackStarted"))}>{t("dashboardPlay")}</button>
          <QueueTrackActions track={item.track} pending={pending} send={send} />
        </div>
      </div>
    </article>)}</div>
    {!items.length && <p class="empty">{t("nowPlayingNoSimilarTracksInYourLibraryOrRecommendations")}</p>}
  </dialog>;
}
