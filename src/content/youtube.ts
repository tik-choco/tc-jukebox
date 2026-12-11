import type { YoutubeCommand, YoutubeInbound } from "../shared/messages";
import { isVolume } from "../shared/volume";
import { isYoutubeAd, shouldReportEnded } from "./playback";

let port: chrome.runtime.Port | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let video: HTMLVideoElement | undefined;
let wantsPlay = false;
let audio: { volume: number; muted: boolean } | undefined;
let playingVideoId = "";
let started = false;
let managed = false;
let observedPlayer: Element | undefined;
// YouTube audio is never captured or analysed; the visualizer follows playback position instead.
function setManaged(active: boolean) {
  if (active && !managed) videoObserver.observe(document.documentElement, { childList: true, subtree: true });
  managed = active;
  if (!active) {
    videoObserver.disconnect();
    playerObserver.disconnect();
    observedPlayer = undefined;
  }
}
function player(): Element | null {
  // Hover previews also use .html5-video-player; the watch player has the fixed ID.
  return document.getElementById("movie_player") ?? document.querySelector(".html5-video-player");
}
/** Ads are never touched; TC audio returns as soon as the player leaves the ad state. */
function observePlayer() {
  const current = managed ? player() ?? undefined : undefined;
  if (current === observedPlayer) return;
  playerObserver.disconnect();
  observedPlayer = current;
  if (current) playerObserver.observe(current, { attributes: true, attributeFilter: ["class"] });
}

function videoId(): string {
  return new URL(location.href).searchParams.get("v") ?? "";
}
function adShowing(): boolean {
  return isYoutubeAd(player()?.classList ?? []);
}
function mainVideo(): HTMLVideoElement | undefined {
  // Other video elements (e.g. hover previews) can precede the watch player's own video.
  return document.querySelector<HTMLVideoElement>("#movie_player video.html5-main-video")
    ?? document.querySelector<HTMLVideoElement>("video") ?? undefined;
}
function send(message: YoutubeInbound) {
  try { port?.postMessage(message); } catch { /* Reconnection resumes status delivery. */ }
}
function report() {
  if (!managed || !video || !videoId()) return;
  const ad = adShowing();
  const playing = started && !video.paused && !video.ended;
  applyAudio();
  if (!playingVideoId && !ad && !video.ended && video.readyState >= 1) playingVideoId = videoId();
  send({ type: "yt-state", videoId: videoId(), currentTime: video.currentTime, duration: Number.isFinite(video.duration) ? video.duration : 0, paused: video.paused, ended: video.ended, playing, ad });
}
async function play() {
  if (!managed) return;
  const current = video;
  if (!current) return;
  applyAudio();
  const ad = adShowing();
  try {
    await current.play();
    if (video === current && !started && !current.paused && !current.ended) onPlaying();
  }
  catch (error) {
    if (managed && !ad && !adShowing() && error instanceof DOMException && error.name === "NotAllowedError") send({ type: "yt-blocked" });
  }
}
/** YouTube may restore its saved audio on any player transition; ads keep YouTube's own audio. */
function applyAudio() {
  if (!managed || !video || !audio || adShowing()) return;
  if (video.volume !== audio.volume / 100) video.volume = audio.volume / 100;
  if (video.muted !== audio.muted) video.muted = audio.muted;
}
function onPlaying() {
  started = true;
  applyAudio();
  report();
}
function onPaused() {
  started = false;
  report();
}
function onEnded() {
  if (!managed) return;
  report();
  if (video && shouldReportEnded({ ad: adShowing(), urlVideoId: videoId(), playingVideoId, duration: video.duration, currentTime: video.currentTime, mediaEnded: video.ended })) {
    send({ type: "yt-ended", videoId: playingVideoId });
  }
}
function attachVideo() {
  if (!managed) return;
  observePlayer();
  const found = mainVideo();
  if (found === video) return;
  if (video) {
    video.removeEventListener("play", applyAudio);
    video.removeEventListener("playing", onPlaying);
    video.removeEventListener("pause", onPaused);
    video.removeEventListener("emptied", onPaused);
    video.removeEventListener("ended", onEnded);
    video.removeEventListener("loadedmetadata", onLoaded);
    video.removeEventListener("volumechange", applyAudio);
  }
  video = found;
  started = false;
  playingVideoId = "";
  if (!video) return;
  if (!adShowing() && video.readyState >= 1) playingVideoId = videoId();
  video.addEventListener("play", applyAudio);
  video.addEventListener("playing", onPlaying);
  video.addEventListener("pause", onPaused);
  video.addEventListener("emptied", onPaused);
  video.addEventListener("ended", onEnded);
  video.addEventListener("loadedmetadata", onLoaded);
  video.addEventListener("volumechange", applyAudio);
  applyAudio();
  if (wantsPlay) void play();
  report();
}
function onLoaded() {
  if (!managed) return;
  if (!adShowing()) playingVideoId = videoId();
  if (wantsPlay) void play();
  else applyAudio();
  report();
}
function connect() {
  try {
    port = chrome.runtime.connect({ name: "yt" });
    port.onMessage.addListener((message: YoutubeCommand) => {
      if (message.type === "yt-observe") {
        setManaged(message.active);
        if (managed) { attachVideo(); report(); }
        else {
          // Explicit release differs from a service worker disconnect: this
          // page is no longer a player, even if its media keeps playing.
          wantsPlay = false;
          audio = undefined;
        }
        return;
      }
      if (message.type !== "yt-cmd") return;
      setManaged(true);
      attachVideo();
      if (message.cmd === "audio" && isVolume(message.volume) && typeof message.muted === "boolean") {
        audio = { volume: message.volume, muted: message.muted };
        applyAudio();
      }
      if (message.cmd === "play") { wantsPlay = true; void play(); }
      if (message.cmd === "pause") { wantsPlay = false; video?.pause(); }
      if (message.cmd === "seek" && video && Number.isFinite(message.value)) video.currentTime = Math.max(0, Math.min(message.value!, Number.isFinite(video.duration) ? video.duration : message.value!));
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      port = undefined;
      setManaged(false);
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, 1_000);
    });
    report();
  } catch { reconnectTimer = setTimeout(connect, 2_000); }
}

document.addEventListener("yt-navigate-finish", () => { attachVideo(); report(); });
const videoObserver = new MutationObserver(attachVideo);
const playerObserver = new MutationObserver(applyAudio);
setInterval(() => { attachVideo(); report(); }, 1_000);
attachVideo();
connect();
