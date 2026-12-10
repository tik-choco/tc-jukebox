import { localizedLanguage, localizedMessage as t } from "../shared/localized-message";
import { formatAppError } from "../shared/app-error";
import { Heart, Music, Pause, Play, Plus, SkipBack, SkipForward, type IconNode } from "lucide";
import { createIcon } from "../shared/icons";
import { animateIcon, animateLike, bindSliderMotion } from "../shared/motion";
import type { PanelInbound, PanelOutbound, PlayerCommand, PlayerView } from "../shared/messages";
import { installTheme } from "../shared/theme-runtime";
import { createPanelEmbed } from "./embed";
import { guardPanelVisibility } from "./visibility";
import { createVolumeControl, volumeControlStyles } from "../shared/volume-control";
import { openPlaylistPicker } from "../shared/playlist-picker";
import { createSnackbar } from "../shared/snackbar";
import { playerTrackArtist } from "../shared/ai-songs";
import { createBrandLogo } from "../shared/brand";
import { createPlaybackTarget } from "./playback-target";
import { sanitizeArtwork } from "../core/protocol";
import { createArtworkLighting } from "../shared/artwork-lighting";
import { createPlaybackModes, createSleepControl } from "../shared/player-controls";
import { createQueueEditor } from "../shared/queue-editor";
import { createRadioEndedNotice } from "../shared/radio";
import { installPlayerKeyboard } from "../shared/player-keyboard";
import { createLyrics } from "../shared/lyrics-controller";
import "./style.css";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
document.documentElement.lang = localizedLanguage();
document.title = t("sidePanelTitle");
const app = document.getElementById("app")!;
app.hidden = true;
void installTheme().ready.then(() => { app.hidden = false; });
const volumeStyle = element("style", volumeControlStyles);
app.append(volumeStyle);
const heading = element("h1");
heading.append(createBrandLogo());
const consentNotice = element("p", t("sidePanelCompleteTheSetupGuideBeforeUsingNetworkFeatures"));
consentNotice.hidden = true;
const welcome = element("button", t("popupGettingStarted"));
welcome.type = "button";
welcome.addEventListener("click", () => { void chrome.runtime.sendMessage({ target: "background", type: "open-dashboard", welcome: true }); });
consentNotice.append(welcome);
const video = element("div");
video.className = "video";
const videoRegion = element("div");
videoRegion.className = "video-region";
videoRegion.append(video, createIcon(Music, { className: "video-placeholder" }));
const sizeNotice = element("p", t("sidePanelWidenTheSidePanelToPlayTracks"));
sizeNotice.className = "size-notice";
sizeNotice.setAttribute("role", "status");
sizeNotice.hidden = true;
const details = element("div");
details.className = "details";
const nowPlaying = element("section");
nowPlaying.className = "now-playing glass";
nowPlaying.setAttribute("aria-label", t("dashboardNowPlaying"));
const updateLighting = createArtworkLighting(nowPlaying);
const title = element("h2", t("sidePanelChooseATrackToPlay"));
const artist = element("p");
const source = element("p");
source.className = "playlist-source";
source.hidden = true;
const status = element("p");
status.className = "status";
status.setAttribute("role", "status");
status.id = "player-status";
status.setAttribute("aria-live", "polite");
const controls = element("div");
controls.className = "controls";
const seek = element("input");
seek.type = "range";
seek.className = "motion-slider";
const stopSeekMotion = bindSliderMotion(seek);
seek.min = "0";
seek.step = "1";
seek.max = "0";
seek.value = "0";
seek.disabled = true;
seek.setAttribute("aria-label", t("overlayPlaybackPosition"));
const time = element("p", "0:00 / 0:00");
const queueEditor = createQueueEditor({ request: request => {
  void chrome.runtime.sendMessage({ target: "background", ...request }).then(async reply => {
    if (!reply?.ok) {
      status.textContent = reply ? formatAppError(reply, "sidePanelCouldNotUpdateTheQueue") : t("sidePanelCouldNotUpdateTheQueue");
      const latest = await chrome.runtime.sendMessage({ target: "background", type: "queue-state" });
      if (latest?.ok) queueEditor.update(latest.queue, latest.queueIndex, latest.revision, latest.radio);
    }
  }).catch(() => { status.textContent = t("sidePanelCouldNotUpdateTheQueue"); });
}, stopRadio: () => {
  void chrome.runtime.sendMessage({ target: "background", type: "radio-stop" }).then(reply => {
    if (reply?.ok) completion.show(t("radioStopped"));
    else status.textContent = reply ? formatAppError(reply, "popupActionFailed") : t("popupActionFailed");
  }).catch(() => { status.textContent = t("popupActionFailed"); });
} });
const radioEnded = createRadioEndedNotice();
const queue = queueEditor.element;
const playbackTarget = createPlaybackTarget(message => { status.textContent = message; });
const completion = createSnackbar();
nowPlaying.append(title, artist, source, controls, seek, time, status);
details.append(heading, consentNotice, nowPlaying, playbackTarget, queue);
app.append(videoRegion, sizeNotice, details, completion.element);
let state: PlayerView | undefined;
let seeking = false;
let generation = 0;
let port: chrome.runtime.Port | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
function send(message: PanelInbound) {
  try { port?.postMessage(message); } catch { disconnect(); }
}
const player = createPanelEmbed(video, (token, event) => {
  embed.observe(event);
  send({ type: "panel-event", generation: token, event });
});
const embed = guardPanelVisibility(video, sizeNotice, player, token => {
  send({ type: "panel-event", generation: token, event: { type: "error", code: 5 } });
});
function command(cmd: PlayerCommand, value?: number) {
  if (cmd === "toggle" && state?.output === "embed") embed.command(state.playing ? "pause" : "play");
  send({ type: "panel-command", cmd, value });
}
const lyricsSection = element("details");
lyricsSection.className = "panel-lyrics glass";
lyricsSection.append(element("summary", t("lyricsHeading")));
let lyrics: ReturnType<typeof createLyrics> | undefined;
details.insertBefore(lyricsSection, queue);
lyricsSection.addEventListener("toggle", () => {
  if (!lyricsSection.open) return;
  if (!lyrics) {
    lyrics = createLyrics(seconds => command("seek", seconds));
    lyricsSection.append(lyrics.element);
  }
  if (state) lyrics.update(state);
});
function button(label: string, cmd: PlayerCommand, icon: IconNode, showLabel = false) {
  const node = element("button");
  node.title = label;
  node.setAttribute("aria-label", label);
  node.append(createIcon(icon));
  if (showLabel) {
    node.className = "icon-label";
    node.append(label);
  }
  node.type = "button";
  node.addEventListener("click", () => command(cmd));
  controls.append(node);
  return node;
}
const previous = button(t("popupPrevious"), "prev", SkipBack);
previous.className = "tonal playback-button";
const toggle = button(t("dashboardPlay"), "toggle", Play);
toggle.className = "filled playback-button playback-button--primary";
toggle.setAttribute("aria-pressed", "false");
const next = button(t("popupNext"), "next", SkipForward);
next.className = "tonal playback-button";
const like = button(t("friendsLiked"), "like", Heart, true);
const playlistAdd = element("button");
playlistAdd.append(createIcon(Plus), t("playlistPickerTitle"));
playlistAdd.type = "button";
playlistAdd.setAttribute("aria-label", t("playlistPickerTitle"));
playlistAdd.className = "tonal icon-label";
playlistAdd.disabled = true;
playlistAdd.addEventListener("click", () => {
  if (state?.current && !state.preview) void openPlaylistPicker(app, [state.current.track], { notify: (message, completed) => {
    if (completed) completion.show(message);
    else status.textContent = message;
  } });
});
controls.append(playlistAdd);
const noTrackHelp = t("sidePanelChooseATrackToAddItToA");
const unavailable = element("p", noTrackHelp);
unavailable.id = "player-unavailable";
unavailable.className = "description";
nowPlaying.insertBefore(unavailable, seek);
for (const control of [previous, toggle, next, like, seek, playlistAdd]) control.setAttribute("aria-describedby", "player-unavailable player-status");
const joinListening = element("button", t("listenTapToJoin"));
joinListening.type = "button";
joinListening.className = "filled";
joinListening.hidden = true;
joinListening.addEventListener("click", () => command("toggle"));
nowPlaying.insertBefore(joinListening, controls);
const volume = createVolumeControl(command);
controls.append(volume.element);
const modes = createPlaybackModes(command);
const sleep = createSleepControl(value => {
  void chrome.runtime.sendMessage({ target: "background", type: "sleep-timer", value }).then(reply => {
    if (!reply?.ok) status.textContent = reply ? formatAppError(reply, "sidePanelCouldNotChangeTheTimer") : t("sidePanelCouldNotChangeTheTimer");
  }).catch(() => { status.textContent = t("sidePanelCouldNotChangeTheTimer"); });
});
nowPlaying.append(modes.element, sleep.element);
const removeKeyboard = installPlayerKeyboard({ getState: () => state, command });
window.addEventListener("pagehide", () => { removeKeyboard(); stopSeekMotion(); sleep.destroy(); lyrics?.destroy(); }, { once: true });
const dashboard = element("button", t("recsOpenLibrary"));
dashboard.type = "button";
dashboard.className = "text";
dashboard.addEventListener("click", () => void chrome.runtime.openOptionsPage());
controls.append(dashboard);
seek.addEventListener("change", () => command("seek", Number(seek.value)));
seek.addEventListener("pointerdown", () => { seeking = true; });
seek.addEventListener("pointerup", () => { seeking = false; });
seek.addEventListener("pointercancel", () => { seeking = false; });
function clock(seconds: number) {
  const value = Math.max(0, Math.floor(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}
function disconnect() {
  port = undefined;
  embed.stop();
  status.textContent = chrome.runtime.id ? t("sidePanelReconnecting") : t("sidePanelReopenTheSidePanel");
  for (const control of [previous, toggle, next, like, seek, playlistAdd]) control.disabled = true;
  clearTimeout(reconnectTimer);
  if (chrome.runtime.id && !document.hidden) reconnectTimer = setTimeout(connect, 1_000);
}
function receive(message: PanelOutbound) {
  if (message.type === "embed-stop") {
    embed.stop();
    send({ type: "panel-stopped", generation: message.generation });
  } else if (message.type === "embed-load") {
    if (document.hidden) { hidden(); return; }
    generation = message.generation;
    try { embed.load(generation, message.videoId, message.position, message.playing, message.volume, message.muted); }
    catch { send({ type: "panel-event", generation, event: { type: "error", code: 5 } }); }
  } else if (message.type === "embed-command") {
    if (message.generation === generation) embed.command(message.cmd, message.value);
  } else if (message.type === "panel-result") {
    if (!message.ok) status.textContent = formatAppError(message, "nowPlayingPlaybackCommandFailed");
  } else if (message.type === "state") {
    const priorState = state;
    state = message.state;
    if (lyricsSection.open) lyrics?.update(state);
    modes.update(state);
    sleep.update(state);
    consentNotice.hidden = !state.consentPending;
    volume.update(state.volume, state.muted);
    const preview = state.preview;
    updateLighting(preview ? undefined : sanitizeArtwork(state.current?.track.artwork));
    title.textContent = preview?.title ?? state.current?.track.title ?? t("sidePanelChooseATrackToPlay");
    artist.textContent = preview ? t("popupPreviewHint") : state.current ? playerTrackArtist(state.current.track) : "";
    video.hidden = state.output === "local";
    sizeNotice.style.display = state.output === "local" ? "none" : "";
    if (state.output === "local") sizeNotice.hidden = true;
    const playlistName = !preview && state.current && (state.playlistSource || state.radio) ? state.sourceName : undefined;
    void radioEnded(state.radioEnded).then(show => { if (show) completion.show(t("radioEnded")); });
    source.textContent = playlistName ?? "";
    source.hidden = !playlistName;
    playlistAdd.disabled = !!preview || !state.current;
    if (toggle.getAttribute("aria-pressed") !== String(state.playing)) {
      const previous = toggle.firstElementChild ?? undefined;
      const icon = createIcon(state.playing ? Pause : Play);
      toggle.replaceChildren(icon);
      if (priorState) animateIcon(icon, previous);
    }
    toggle.title = state.playing ? t("popupPause") : t("dashboardPlay");
    toggle.setAttribute("aria-label", toggle.title);
    toggle.setAttribute("aria-pressed", String(state.playing));
    const liked = Boolean(state.current?.liked);
    const likeLabel = liked ? t("sidePanelLiked") : t("friendsLiked");
    if (like.getAttribute("aria-pressed") !== String(liked)) {
      like.replaceChildren(createIcon(Heart, { filled: liked }), likeLabel);
      if (priorState?.current?.track.id === state.current?.track.id && priorState?.current?.liked !== liked) animateLike(like, liked);
      like.title = likeLabel;
      like.setAttribute("aria-label", likeLabel);
      like.setAttribute("aria-pressed", String(liked));
    }
    for (const control of [previous, toggle, next, like]) control.disabled = false;
    for (const control of [previous, next, like]) control.disabled = !!preview;
    for (const control of [previous, next]) control.disabled ||= state.preparing === true;
    toggle.disabled = preview?.loading === true || state.preparing === true;
    unavailable.textContent = preview?.loading ? t("sidePanelFetchingPreviewAudioPlaybackWillBeAvailableWhen") : preview
      ? t("sidePanelQueueControlsAndAddingToPlaylistsAreUnavailable") : !state.current
        ? noTrackHelp : state.duration <= 0
          ? t("sidePanelSeekingIsAvailableOnceTheDurationIsKnown") : "";
    unavailable.hidden = !unavailable.textContent;
    seek.max = String(state.duration);
    if (!seeking) seek.value = String(state.position);
    seek.disabled = state.preparing === true || (!state.current && !preview) || preview?.loading === true || state.duration <= 0;
    joinListening.hidden = !state.listenBlocked || state.preparing === true;
    status.classList.toggle("motion-tide", state.preparing === true || preview?.loading === true);
    time.textContent = `${clock(state.position)} / ${clock(state.duration)}`;
    status.textContent = state.preparing ? t("dashboardPreparingYouTube") : preview?.loading ? t("popupPreviewLoading") : state.listenBlocked
      ? t("listenBlocked") : state.needsGesture
      ? state.output === "tab" ? t("sidePanelClickTheVideoInTheYouTubeTab") : t("popupPressPlay")
      : state.output === "tab" && state.current ? t("sidePanelPlaybackIsRoutedToTheYouTubeTab") : "";
    queue.hidden = !!preview;
    queue.querySelector<HTMLElement>(".queue")!.hidden = !!preview;
    queueEditor.update(message.queue, state.queueIndex, state.queueRevision, preview ? undefined : state.radio);
  }
}
function connect() {
  if (port || document.hidden) return;
  try {
    const connection = chrome.runtime.connect({ name: "player-panel" });
    port = connection;
    connection.onMessage.addListener(message => { if (port === connection) receive(message); });
    connection.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port === connection) disconnect();
    });
    send({ type: "panel-ready" });
  } catch { disconnect(); }
}
function hidden() {
  clearTimeout(reconnectTimer);
  embed.stop();
  send({ type: "panel-hidden" });
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) hidden();
  else if (port) send({ type: "panel-ready" });
  else connect();
});
window.addEventListener("pagehide", hidden);
connect();
