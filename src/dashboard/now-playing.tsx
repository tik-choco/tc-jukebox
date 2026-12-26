import { panelErrorMessage } from "../shared/player-controls";
import { localizedMessage as t } from "../shared/localized-message";
import { formatAppError } from "../shared/app-error";
import { Music, Pause, Play, Radio, SkipBack, SkipForward } from "lucide";
import { Icon } from "../shared/icons";
import { MotionIcon } from "../shared/motion-icon";
import { bindSliderMotion } from "../shared/motion";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { LibraryEntry, Recommendation, Track } from "../core/types";
import type { RadioSeed } from "../core/radio";
import { sanitizeArtwork } from "../core/protocol";
import { similarTracks } from "../core/similar";
import { playerTrackArtist } from "../shared/ai-songs";
import { createArtworkLighting } from "../shared/artwork-lighting";
import type { PlayerCommand, PlayerView, QueueResult } from "../shared/messages";
import { PlayerExtras } from "../shared/player-extras";
import { playlistTrackSnapshot } from "../shared/playlist-track";
import { RadioStatus } from "../shared/radio-status";
import { Lyrics } from "../shared/lyrics";
import { Volume } from "../popup/volume";
import type { PlaylistSend } from "./playlist-picker";
import { openDashboardQueue } from "./queue-dialog";
import { VisualizerPanel } from "./visualizer/panel";
import "./now-playing.css";

function time(seconds: number) {
  const value = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

export function NowPlaying({ state, library, recommendations, send, following = false, saveRadio }: {
  state?: PlayerView; library: LibraryEntry[]; recommendations: Recommendation[]; send: PlaylistSend;
  /** Following a listen-together host: only the host may start a radio. */
  following?: boolean;
  /** Saves the playing radio as a station (dashboard only). */
  saveRadio?: (seed: RadioSeed) => void;
}) {
  const [queue, setQueue] = useState<Extract<QueueResult, { ok: true }>>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [starting, setStarting] = useState(false);
  const [seeking, setSeeking] = useState<number>();
  const [showVisualizer, setShowVisualizer] = useState(false);
  const artworkHost = useRef<HTMLElement>(null);
  const seekSlider = useRef<HTMLInputElement>(null);
  const lighting = useRef<ReturnType<typeof createArtworkLighting>>();
  const track = state?.current?.track;
  const preview = state?.preview;
  const preparing = starting || state?.preparing === true;
  useEffect(() => {
    if (seekSlider.current) return bindSliderMotion(seekSlider.current);
  }, [!!track, !!preview]);
  const artwork = !preview && sanitizeArtwork(track?.artwork);
  const similar = useMemo(() => track && !preview ? similarTracks(track, library, recommendations).slice(0, 6) : [], [track, preview, library, recommendations]);
  useEffect(() => {
    if (artworkHost.current && !lighting.current) lighting.current = createArtworkLighting(artworkHost.current);
    lighting.current?.(artwork || undefined);
  }, [artwork, !!track, !!preview]);
  useEffect(() => {
    let active = true;
    void chrome.runtime.sendMessage({ target: "background", type: "queue-state" }).then((reply: QueueResult) => {
      if (active && reply?.ok) setQueue(reply);
    }).catch(() => { if (active) setError(t("nowPlayingCouldNotLoadTheQueue")); });
    return () => { active = false; };
  }, [state?.queueRevision, state?.queueIndex]);
  useEffect(() => setSeeking(undefined), [track?.id, !!preview]);
  const request = async (message: object) => {
    setError("");
    try {
      const reply = await chrome.runtime.sendMessage({ target: "background", ...message });
      if (!reply?.ok) throw new Error(reply ? formatAppError(reply, "nowPlayingPlaybackCommandFailed") : t("nowPlayingPlaybackCommandFailed"));
    } catch (reason) { setError(formatAppError(reason, "nowPlayingPlaybackCommandFailed")); }
  };
  const command = async (cmd: PlayerCommand, value?: number) => {
    if (preparing && ["toggle", "next", "prev", "seek"].includes(cmd)) return;
    if (pending && !["seek", "volume", "mute"].includes(cmd)) return;
    const startsVideo = cmd === "toggle" && !state?.playing && !preview && !track?.localAudioId;
    if (startsVideo) setStarting(true);
    setPending(true);
    try {
      await request(cmd === "toggle" && !state?.playing && !preview
        ? { type: "start-playback", playbackTarget: state?.playbackTarget }
        : { type: "player-command", cmd, ...(value === undefined ? {} : { value }) });
    } finally { if (startsVideo) setStarting(false); setPending(false); }
  };
  if (!state || (!track && !preview)) return <section class="panel empty now-playing">{t("nowPlayingPlayATrackToSeeWhatSPlaying")}</section>;
  const title = preview?.title ?? track?.title;
  const artist = preview ? t("nowPlayingGLOBALAITrackPreview") : track && playerTrackArtist(track);
  const playing = preview?.playing ?? state.playing;
  const duration = preview?.duration ?? state.duration;
  const position = preview?.position ?? state.position;
  const librarySource = library.find(entry => entry.track.id === track?.id)?.source;
  // A radio name comes first, even for an AI track, so the listener sees the radio that is playing.
  const source = preview ? t("nowPlayingGLOBALPreview") : state.radio && state.sourceName ? state.sourceName : track?.localAudioId ? t("dashboardAiTrack") : state.sourceName ?? librarySource ??
    (track?.spotifyId || track?.id.startsWith("sp:") ? "Spotify" : track?.youtubeId || track?.id.startsWith("yt:") ? "YouTube" : t("nowPlayingExternalMusic"));
  const next = preview ? [] : queue?.queue.slice(queue.queueIndex + 1, queue.queueIndex + 7) ?? [];
  const select = (item: Track, index: number) => <li key={`${item.id}:${index}`}><span><strong>{item.title}</strong><span>{playerTrackArtist(item)}</span></span><button type="button" class="text" disabled={pending} aria-label={t("homePlayCard", item.title)} onClick={() => void request({ type: "queue-select", index: (queue?.queueIndex ?? -1) + index + 1, revision: queue?.revision })}>{t("dashboardPlay")}</button></li>;
  return <div class="now-playing">
    <section class="panel now-playing-main" ref={artworkHost} aria-label={t("popupNowPlaying")}>
      <div class="now-playing-art" aria-hidden="true">{artwork ? <img src={artwork} alt="" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} /> : <Icon icon={Music} className="artwork-icon" />}</div>
      <div class="now-playing-details"><h2>{title}</h2><p class="artist">{artist}</p><p class="description">{source}</p></div>
      <label class="now-playing-seek">{t("overlayPlaybackPosition")}<input ref={seekSlider} class="motion-slider" type="range" min="0" max={duration || 0} step="0.1" value={seeking ?? position} aria-label={t("overlayPlaybackPosition")} disabled={preparing || !!preview || !duration} onInput={event => setSeeking(Number(event.currentTarget.value))} onChange={event => { void command("seek", Number(event.currentTarget.value)); setSeeking(undefined); }} /></label>
      <div class="now-playing-time"><span>{time(seeking ?? position)}</span><span>{time(duration)}</span></div>
      <div class="now-playing-transport" role="group" aria-label={t("nowPlayingPlaybackControls")}>
        <button type="button" class="tonal playback-button" aria-label={t("popupPrevious")} disabled={pending || preparing || !!preview} onClick={() => void command("prev")}><Icon icon={SkipBack} /></button>
        <button type="button" class="filled playback-button playback-button--primary" aria-label={playing ? t("popupPause") : t("dashboardPlay")} aria-pressed={playing} aria-describedby={preparing ? "now-playing-preparing" : undefined} disabled={pending || preparing || preview?.loading} onClick={() => void command("toggle")}><MotionIcon icon={playing ? Pause : Play} /></button>
        <button type="button" class="tonal playback-button" aria-label={t("popupNext")} disabled={pending || preparing || !!preview} onClick={() => void command("next")}><Icon icon={SkipForward} /></button>
      </div>
      {state.panelError && <p role="status">{panelErrorMessage(state.panelError)}</p>}
      {preparing && <p id="now-playing-preparing" class="motion-tide" role="status">{t("dashboardPreparingYouTube")}</p>}
      {!preview && track && (state.radio
        ? <RadioStatus radio={state.radio} pending={pending} stop={() => void send({ type: "radio-stop" }, t("radioStopped"))}
          save={saveRadio && (() => saveRadio(state.radio!.seed))} />
        : <div class="now-playing-radio">
          <button type="button" class="tonal icon-label motion-press" disabled={pending || following}
            aria-describedby={following ? "now-playing-radio-reason" : undefined}
            onClick={() => void send({ type: "radio-start", seed: { kind: "track", track: playlistTrackSnapshot(track) } }, t("radioStarted"))}>
            <Icon icon={Radio} />{t("radioStartTrack")}</button>
          {following && <p id="now-playing-radio-reason" class="description">{t("radioFollowingUnavailable")}</p>}
        </div>)}
      <PlayerExtras state={state} command={(cmd, value) => { void command(cmd, value); }} sleep={value => { void request({ type: "sleep-timer", value }); }} />
      <Volume volume={state.volume} muted={state.muted} send={(cmd, value) => { void command(cmd, value); }} />
      {error && <p role="alert">{error}</p>}
    </section>
    <section class="panel now-playing-lyrics" aria-label={t("nowPlayingNowPlayingDisplay")}>
      <div class="segmented now-playing-display" role="group" aria-label={t("nowPlayingSwitchView")}>
        <button type="button" class="tonal" aria-pressed={!showVisualizer} onClick={() => setShowVisualizer(false)}>{t("lyricsHeading")}</button>
        <button type="button" class="tonal" aria-pressed={showVisualizer} onClick={() => setShowVisualizer(true)}>{t("nowPlayingVisualizer")}</button>
      </div>
      {showVisualizer ? <VisualizerPanel sourceKey={`${preview?.title ?? track?.id}:${state.output}`} trackKey={preview ? `preview:${preview.title}` : track!.id} playing={playing} position={position} supported={!!preview || state.output === "local"} />
        : <Lyrics state={state} onSeek={seconds => { void command("seek", seconds); }} />}
    </section>
    <section class="panel now-playing-list"><div class="section-toolbar"><h2>{t("nowPlayingUpNext")}</h2><button type="button" class="text" onClick={openDashboardQueue}>{t("nowPlayingEditQueue")}</button></div>{next.length ? <ol>{next.map(select)}</ol> : <p class="description">{t("nowPlayingNoUpcomingTracks")}</p>}</section>
    <section class="panel now-playing-list"><h2>{t("dashboardSimilar")}</h2>{similar.length ? <ul>{similar.map(item => <li key={item.track.id}><span><strong>{item.track.title}</strong><span>{playerTrackArtist(item.track)}</span></span><button type="button" class="text" aria-label={t("homePlayCard", item.track.title)} onClick={() => void send({ type: "play", source: item.source, trackId: item.track.id }, t("dashboardPlaybackStarted"))}>{t("dashboardPlay")}</button></li>)}</ul> : <p class="description">{t("nowPlayingNoSimilarTracksInYourLibraryOrRecommendations")}</p>}</section>
  </div>;
}
