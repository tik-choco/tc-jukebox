import { useId } from "preact/hooks";
import { localizedMessage as t } from "../shared/localized-message";
import type { Track } from "../core/types";
import { playlistTrackSnapshot } from "../shared/playlist-track";
import { artistRadioAvailable } from "../shared/radio";
import type { PlaylistSend } from "./playlist-picker";

/** Which radios a track menu offers, and whether starting one is blocked while following a host. */
export interface TrackRadioOptions {
  artist?: boolean;
  following?: boolean;
}

export function QueueTrackActions(props: { pending: boolean; send: PlaylistSend } & ({ track: Track; radio?: TrackRadioOptions } | { tracks: readonly Track[]; title: string })) {
  const { pending, send } = props;
  const title = "track" in props ? props.track.title : props.title;
  const enqueue = (next: boolean) => {
    const tracks = ("track" in props ? [props.track] : props.tracks).map(playlistTrackSnapshot);
    return send({ type: "queue-add", tracks, ...(next ? { next } : {}) }, next ? t("queuePlayNextStatus") : t("queueAddedStatus"));
  };
  const radio = "track" in props ? props.radio : undefined;
  const reasonId = useId();
  const blocked = radio?.following === true;
  // While following a host the buttons stay focusable (aria-disabled) so the reason can be read from the keyboard.
  const radioButton = (label: string, start: () => void) => <button class="text" type="button" disabled={pending}
    aria-disabled={blocked ? "true" : undefined} aria-describedby={blocked ? reasonId : undefined}
    title={blocked ? t("radioFollowingUnavailable") : undefined} onClick={() => { if (!blocked) start(); }}>{label}</button>;
  return <div class="queue-track-actions" role="group" aria-label={t("queueTrackActions").replace("$1", () => title)}>
    <button class="text" type="button" disabled={pending} onClick={() => void enqueue(true)}>{t("queuePlayNext")}</button>
    <button class="text" type="button" disabled={pending} onClick={() => void enqueue(false)}>{t("queueAdd")}</button>
    {radio && "track" in props && <>
      {radioButton(t("radioStartTrack"), () => void send({ type: "radio-start", seed: { kind: "track", track: playlistTrackSnapshot(props.track) } }, t("radioStarted")))}
      {radio.artist && artistRadioAvailable(props.track) && radioButton(t("radioStartArtist"),
        () => void send({ type: "radio-start", seed: { kind: "artist", artist: props.track.artist.trim() } }, t("radioStarted")))}
      {blocked && <span id={reasonId} hidden>{t("radioFollowingUnavailable")}</span>}
    </>}
  </div>;
}
