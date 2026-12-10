import { AudioLines, ListMusic, Music, Pause, Play, SkipBack, SkipForward } from "lucide";
import { Icon } from "../shared/icons";
import { MotionIcon } from "../shared/motion-icon";
import { Odometer } from "../shared/odometer";
import { useEffect, useRef, useState } from "preact/hooks";
import { sanitizeArtwork } from "../core/protocol";
import { playerTrackArtist } from "../shared/ai-songs";
import type { PlayerCommand, PopupRequest, PopupStateResult } from "../shared/messages";
import { Volume } from "../popup/volume";
import { installPlayerKeyboard } from "../shared/player-keyboard";
import type { PlayerView } from "../shared/messages";
import { PlayerExtras } from "../shared/player-extras";
import { RadioStatus } from "../shared/radio-status";
import { openDashboardQueue } from "./queue-dialog";
import type { Track } from "../core/types";
import { localizedMessage as t } from "../shared/localized-message";
import { formatAppError } from "../shared/app-error";

function YouTubeLinkRecovery({ trackId, refresh }: { trackId: string; refresh: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);

  const submit = async (url: string) => {
    setPending(true);
    setError("");
    try {
      const reply = await chrome.runtime.sendMessage({ target: "background", type: "playback-retry-link", trackId, url });
      if (reply?.ok) {
        setOpen(false);
        await refresh();
      } else setError(reply ? formatAppError(reply, "playbackLinkFailed") : t("playbackLinkFailed"));
    } catch { setError(t("playbackLinkFailed")); }
    finally { setPending(false); }
  };

  return <div class="player-bar-status player-bar-link-recovery">
    <p role="status">{t("playbackLinkNotFound")}</p>
    {open ? <form noValidate onSubmit={event => {
      event.preventDefault();
      if (!pending && input.current) void submit(input.current.value);
    }}>
      <label>{t("playbackLinkLabel")}
        <input ref={input} type="url" aria-invalid={!!error} aria-describedby={error ? "player-bar-link-error" : undefined} />
      </label>
      <button class="filled" type="submit" disabled={pending}>{t("playbackLinkRetry")}</button>
      <button class="text" type="button" disabled={pending} onClick={() => { setOpen(false); setError(""); }}>{t("commonCancel")}</button>
    </form> : <button class="text" type="button" onClick={() => setOpen(true)}>{t("playbackLinkOpen")}</button>}
    {error && <p id="player-bar-link-error" role="alert">{error}</p>}
  </div>;
}

type State = Extract<PopupStateResult, { ok: true }>;

export function PlayerBar({ onSettings, onSimilar, onNowPlaying, onState, onNotice, hidden = false }: { onSettings: () => void; onSimilar?: (track: Track) => void; onNowPlaying?: () => void; onState?: (state: PlayerView) => void; onNotice?: (text: string) => void; hidden?: boolean }) {
  const [data, setData] = useState<State>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [starting, setStarting] = useState(false);
  const bar = useRef<HTMLElement>(null);
  const visible = !hidden && !!(data?.state?.current || data?.state?.preview);
  const refresh = useRef<() => Promise<void>>(async () => undefined);
  const keyboardState = useRef<PlayerView>();
  const keyboardCommand = useRef<(cmd: PlayerCommand, value?: number) => void>(() => undefined);
  useEffect(() => installPlayerKeyboard({ getState: () => keyboardState.current, command: (cmd, value) => keyboardCommand.current(cmd, value) }), []);
  useEffect(() => {
    const element = bar.current;
    const shell = element?.closest<HTMLElement>(".app-shell");
    if (!element || !shell) return;
    const measure = () => {
      const height = Math.ceil(element.getBoundingClientRect().height);
      if (height > 0) shell.style.setProperty("--player-bar-height", `${height}px`);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => { observer?.disconnect(); shell.style.removeProperty("--player-bar-height"); };
  }, [visible]);
  useEffect(() => {
    let active = true;
    let latestLoad = 0;
    let port: chrome.runtime.Port | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const request = ++latestLoad;
      const reply: PopupStateResult | undefined = await chrome.runtime.sendMessage({ target: "background", type: "popup-state" });
      if (!active || request !== latestLoad) return;
      if (!reply?.ok) throw new Error(reply ? formatAppError(reply, "playerBarCouldNotLoadPlaybackStatus") : t("playerBarCouldNotLoadPlaybackStatus"));
      setData(reply);
    };
    refresh.current = load;
    const reload = () => { void load().catch(() => { if (active) setError(t("playerBarCouldNotUpdatePlaybackStatus")); }); };
    const connect = () => {
      if (!active || !chrome.runtime.connect) return;
      try {
        const connection = chrome.runtime.connect({ name: "popup" });
        port = connection;
        connection.onMessage.addListener(reload);
        connection.onDisconnect?.addListener(() => {
          if (!active || port !== connection) return;
          port = undefined;
          reconnect = setTimeout(() => { connect(); reload(); }, 1000);
        });
      } catch { reconnect = setTimeout(connect, 1000); }
    };
    const changed = (_changes: Record<string, chrome.storage.StorageChange>, area: string) => { if (area === "local") reload(); };
    connect();
    chrome.storage.onChanged.addListener(changed);
    reload();
    return () => {
      active = false;
      clearTimeout(reconnect);
      chrome.storage.onChanged.removeListener(changed);
      port?.disconnect();
    };
  }, []);

  const send = async (request: PopupRequest): Promise<boolean> => {
    setError("");
    try {
      const reply = await chrome.runtime.sendMessage(request);
      if (!reply?.ok) throw new Error(reply ? formatAppError(reply, "popupNoReply") : t("popupNoReply"));
      await refresh.current();
      return true;
    } catch (reason) { setError(formatAppError(reason, "nowPlayingPlaybackCommandFailed")); return false; }
  };
  const command = async (cmd: PlayerCommand, value?: number) => {
    if ((starting || data?.state.preparing) && ["toggle", "next", "prev", "seek"].includes(cmd)) return;
    if (cmd === "volume" || cmd === "mute" || cmd === "seek" || cmd === "select") {
      await send({ target: "background", type: "player-command", cmd, ...(value === undefined ? {} : { value }) });
      return;
    }
    if (pending) return;
    const startsTab = cmd === "toggle" && !data?.state.playing && !data?.state.preview && data?.settings.playbackTarget === "tab" && !data.state.current?.track.localAudioId;
    if (startsTab) setStarting(true);
    setPending(true);
    try {
      await send(cmd === "toggle" && !data?.state.playing && !data?.state.preview
        ? { target: "background", type: "start-playback", playbackTarget: data?.settings.playbackTarget }
        : { target: "background", type: "player-command", cmd });
    } finally { if (startsTab) setStarting(false); setPending(false); }
  };
  const state = data?.state;
  useEffect(() => { if (state) onState?.(state); }, [state, onState]);
  keyboardState.current = state;
  keyboardCommand.current = (cmd, value) => { void command(cmd, value); };
  if (!visible || !state) return null;
  const preview = state.preview;
  const preparing = starting || state.preparing === true;
  const currentTrack = state.current?.track;
  const title = preview?.title ?? currentTrack?.title;
  const artist = preview ? t("popupPreviewHint") : currentTrack && playerTrackArtist(currentTrack);
  const artwork = !preview && sanitizeArtwork(currentTrack?.artwork);
  const playing = preview?.playing ?? state.playing;
  const output = state.output === "local" ? t("playerBarLocalAudio") : state.output === "embed" ? t("dashboardPlaybackPanel") : state.output === "tab" ? t("playerBarYouTubeTab") : data.settings.playbackTarget === "panel" ? t("dashboardPlaybackPanel") : t("playerBarYouTubeTab");
  return <section ref={bar} class="dashboard-player-bar glass" role="region" aria-label={t("dashboardNowPlaying")}>
    <button type="button" class="player-bar-art player-bar-open" aria-label={t("playerBarOpenNowPlaying")} onClick={onNowPlaying}>{artwork ? <img key={artwork} src={artwork} alt="" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} /> : <Icon icon={Music} className="artwork-icon" />}</button>
    <button type="button" class="player-bar-metadata player-bar-open" aria-label={title ? t("playerBarOpenNowPlayingFor1", title) : t("playerBarOpenNowPlaying")} onClick={onNowPlaying}><span class="player-bar-title" title={title}>{preview && <span>{t("playerBarPreview")}</span>}{title}</span><span class="player-bar-artist" title={artist}>{artist}</span></button>
    <div class="player-bar-transport" role="group" aria-label={t("nowPlayingPlaybackControls")}>
      <button type="button" class="playback-button tonal player-bar-skip" aria-label={t("popupPrevious")} disabled={pending || preparing || !!preview} onClick={() => void command("prev")}><Icon icon={SkipBack} /></button>
      <button type="button" class="playback-button playback-button--primary filled" aria-label={playing ? t("popupPause") : t("dashboardPlay")} aria-pressed={playing} aria-describedby={preparing || preview?.loading || state.listenBlocked || state.needsGesture && state.output === "tab" ? "player-bar-status" : undefined} disabled={pending || preparing || preview?.loading} onClick={() => void command("toggle")}><MotionIcon icon={playing ? Pause : Play} /></button>
      <button type="button" class="playback-button tonal player-bar-skip" aria-label={t("popupNext")} disabled={pending || preparing || !!preview} onClick={() => void command("next")}><Icon icon={SkipForward} /></button>
    </div>
    <div class="player-bar-volume"><Volume volume={state.volume} muted={state.muted} send={(cmd, value) => { void command(cmd, value); }} /></div>
    {(preparing || preview?.loading || state.listenBlocked || state.needsGesture && state.output === "tab") && <p id="player-bar-status" class={`player-bar-status${preparing || preview?.loading ? " motion-tide" : ""}`} role="status">{preparing ? t("dashboardPreparingYouTube") : preview?.loading ? t("popupPreviewLoading") : state.listenBlocked ? t("listenBlocked") : t("popupPressPlayInTab")}</p>}
    {state.listenBlocked && !preparing && <button type="button" class="filled" disabled={pending} onClick={() => void command("toggle")}>{t("listenTapToJoin")}</button>}
    <PlayerExtras state={state} command={(cmd, value) => { void command(cmd, value); }} sleep={value => { void send({ target: "background", type: "sleep-timer", value }); }} />
    {state.radio && !preview && <RadioStatus className="player-bar-radio" radio={state.radio} pending={pending}
      stop={() => void send({ target: "background", type: "radio-stop" }).then(stopped => { if (stopped) onNotice?.(t("radioStopped")); })} />}
    {onSimilar && !preview && currentTrack && <button class="text player-bar-similar" type="button" aria-label={t("playerBarTracksSimilarToTheCurrentTrack")} onClick={() => onSimilar(currentTrack)}><Icon icon={AudioLines} className="player-bar-compact-icon" /><span class="player-bar-button-label">{t("dashboardSimilar")}</span></button>}
    <button class="text player-bar-queue" type="button" aria-label={t("dashboardOpenQueue")} aria-description={t("playerBar1Items", state.queueLength)} onClick={openDashboardQueue}><Icon icon={ListMusic} className="player-bar-compact-icon" /><span class="player-bar-button-label">{t("playerBarQueue")}<Odometer value={state.queueLength} />)</span></button>
    <div class="player-bar-destination"><span>{t("playerBarPlaybackOutput")}{output}</span>{state.playerTabOpen ? <button type="button" class="text" onClick={() => void send({ target: "background", type: "open-player-tab" })}>{t("popupOpenPlayerTab")}</button> : <button type="button" class="text" onClick={onSettings}>{t("playerBarOpenPlaybackSettings")}</button>}</div>
    {state.videoLookupFailed && currentTrack && <YouTubeLinkRecovery key={currentTrack.id} trackId={currentTrack.id} refresh={refresh.current} />}
    {error && <p class="player-bar-status" role="alert">{error}</p>}
  </section>;
}
