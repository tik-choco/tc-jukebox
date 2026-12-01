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
import { installPlayerKeyboard } from "../shared/player-keyboard";
import { createLyrics } from "../shared/lyrics-controller";
import "./style.css";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
const app = document.getElementById("app")!;
app.hidden = true;
void installTheme().ready.then(() => { app.hidden = false; });
const volumeStyle = element("style", volumeControlStyles);
app.append(volumeStyle);
const heading = element("h1");
heading.append(createBrandLogo());
const consentNotice = element("p", "ネットワーク機能を使う前に、はじめにで設定してください。");
consentNotice.hidden = true;
const welcome = element("button", "はじめに");
welcome.type = "button";
welcome.addEventListener("click", () => { void chrome.runtime.sendMessage({ target: "background", type: "open-dashboard", welcome: true }); });
consentNotice.append(welcome);
const video = element("div");
video.className = "video";
const videoRegion = element("div");
videoRegion.className = "video-region";
videoRegion.append(video, createIcon(Music, { className: "video-placeholder" }));
const sizeNotice = element("p", "サイドパネルを広げると再生できます");
sizeNotice.className = "size-notice";
sizeNotice.setAttribute("role", "status");
sizeNotice.hidden = true;
const details = element("div");
details.className = "details";
const nowPlaying = element("section");
nowPlaying.className = "now-playing glass";
nowPlaying.setAttribute("aria-label", "再生中");
const updateLighting = createArtworkLighting(nowPlaying);
const title = element("h2", "曲を選んで再生してください");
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
seek.setAttribute("aria-label", "再生位置");
const time = element("p", "0:00 / 0:00");
const queueEditor = createQueueEditor({ request: request => {
  void chrome.runtime.sendMessage({ target: "background", ...request }).then(async reply => {
    if (!reply?.ok) {
      status.textContent = reply?.error ?? "キューを更新できませんでした。";
      const latest = await chrome.runtime.sendMessage({ target: "background", type: "queue-state" });
      if (latest?.ok) queueEditor.update(latest.queue, latest.queueIndex, latest.revision);
    }
  }).catch(() => { status.textContent = "キューを更新できませんでした。"; });
} });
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
lyricsSection.append(element("summary", "歌詞"));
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
const previous = button("前へ", "prev", SkipBack);
previous.className = "tonal playback-button";
const toggle = button("再生", "toggle", Play);
toggle.className = "filled playback-button playback-button--primary";
toggle.setAttribute("aria-pressed", "false");
const next = button("次へ", "next", SkipForward);
next.className = "tonal playback-button";
const like = button("いいね", "like", Heart, true);
const playlistAdd = element("button");
playlistAdd.append(createIcon(Plus), "プレイリストに追加");
playlistAdd.type = "button";
playlistAdd.setAttribute("aria-label", "プレイリストに追加");
playlistAdd.className = "tonal icon-label";
playlistAdd.disabled = true;
playlistAdd.addEventListener("click", () => {
  if (state?.current && !state.preview) void openPlaylistPicker(app, [state.current.track], { notify: (message, completed) => {
    if (completed) completion.show(message);
    else status.textContent = message;
  } });
});
controls.append(playlistAdd);
const noTrackHelp = "曲を選ぶとプレイリストへの追加と再生位置の変更ができます。";
const unavailable = element("p", noTrackHelp);
unavailable.id = "player-unavailable";
unavailable.className = "description";
nowPlaying.insertBefore(unavailable, seek);
for (const control of [previous, toggle, next, like, seek, playlistAdd]) control.setAttribute("aria-describedby", "player-unavailable player-status");
const volume = createVolumeControl(command);
controls.append(volume.element);
const modes = createPlaybackModes(command);
const sleep = createSleepControl(value => {
  void chrome.runtime.sendMessage({ target: "background", type: "sleep-timer", value }).then(reply => {
    if (!reply?.ok) status.textContent = reply?.error ?? "タイマーを変更できませんでした。";
  }).catch(() => { status.textContent = "タイマーを変更できませんでした。"; });
});
nowPlaying.append(modes.element, sleep.element);
const removeKeyboard = installPlayerKeyboard({ getState: () => state, command });
window.addEventListener("pagehide", () => { removeKeyboard(); stopSeekMotion(); sleep.destroy(); lyrics?.destroy(); }, { once: true });
const dashboard = element("button", "ライブラリを開く");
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
  status.textContent = chrome.runtime.id ? "再接続しています…" : "サイドパネルを開き直してください。";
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
    if (!message.ok) status.textContent = message.error;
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
    title.textContent = preview?.title ?? state.current?.track.title ?? "曲を選んで再生してください";
    artist.textContent = preview ? "近くの人の AI 曲 (試聴)" : state.current ? playerTrackArtist(state.current.track) : "";
    video.hidden = state.output === "local";
    sizeNotice.style.display = state.output === "local" ? "none" : "";
    if (state.output === "local") sizeNotice.hidden = true;
    const playlistName = !preview && state.current && state.playlistSource ? state.sourceName : undefined;
    source.textContent = playlistName ?? "";
    source.hidden = !playlistName;
    playlistAdd.disabled = !!preview || !state.current;
    if (toggle.getAttribute("aria-pressed") !== String(state.playing)) {
      const previous = toggle.firstElementChild ?? undefined;
      const icon = createIcon(state.playing ? Pause : Play);
      toggle.replaceChildren(icon);
      if (priorState) animateIcon(icon, previous);
    }
    toggle.title = state.playing ? "一時停止" : "再生";
    toggle.setAttribute("aria-label", toggle.title);
    toggle.setAttribute("aria-pressed", String(state.playing));
    const liked = Boolean(state.current?.liked);
    const likeLabel = liked ? "いいね済み" : "いいね";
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
    unavailable.textContent = preview?.loading ? "試聴の音声を取得しています。取得後に再生できます。" : preview
      ? "試聴中はキューの操作とプレイリストへの追加はできません。" : !state.current
        ? noTrackHelp : state.duration <= 0
          ? "再生時間を取得すると再生位置を変更できます。" : "";
    unavailable.hidden = !unavailable.textContent;
    seek.max = String(state.duration);
    if (!seeking) seek.value = String(state.position);
    seek.disabled = state.preparing === true || (!state.current && !preview) || preview?.loading === true || state.duration <= 0;
    status.classList.toggle("motion-tide", state.preparing === true || preview?.loading === true);
    time.textContent = `${clock(state.position)} / ${clock(state.duration)}`;
    status.textContent = state.preparing ? "YouTube を準備しています…" : preview?.loading ? "試聴の音声を取得しています…" : state.needsGesture
      ? state.output === "tab" ? "YouTube タブの動画をクリックしてください。" : "▶ 再生を押してください。"
      : state.output === "tab" && state.current ? "再生先は YouTube タブです。" : "";
    queue.hidden = !!preview;
    queue.querySelector<HTMLElement>(".queue")!.hidden = !!preview;
    queueEditor.update(message.queue, state.queueIndex, state.queueRevision);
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
