import type { YoutubeCommand, YoutubeInbound } from "../shared/messages";
import { isVolume } from "../shared/volume";
import { isYoutubeAd, shouldReportEnded } from "./playback";
import { connectVisualizerSource } from "./visualizer-source";

const STARTUP_AUDIO_WINDOW_MS = 5_000;
let port: chrome.runtime.Port | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let video: HTMLVideoElement | undefined;
let wantsPlay = false;
let audio: { volume: number; muted: boolean } | undefined;
let resolutionObserver: MutationObserver | undefined;
let resolutionTimer: ReturnType<typeof setTimeout> | undefined;
let resolvedUrl = "";
let playingVideoId = "";
let started = false;
let startupAudioDeadline = 0;
let managed = false;
let disposeVisualizer: (() => void) | undefined;
function stopVisualizer() { disposeVisualizer?.(); disposeVisualizer = undefined; }
function setManaged(active: boolean) {
  if (active && !managed) videoObserver.observe(document.documentElement, { childList: true, subtree: true });
  managed = active;
  if (active) disposeVisualizer ??= connectVisualizerSource(() => video);
  else {
    videoObserver.disconnect();
    stopVisualizer();
    resolutionObserver?.disconnect();
    clearTimeout(resolutionTimer);
  }
}
window.addEventListener("pagehide", stopVisualizer, { once: true });

function videoId(): string {
  return new URL(location.href).searchParams.get("v") ?? "";
}
function adShowing(): boolean {
  return isYoutubeAd(document.querySelector("#movie_player, .html5-video-player")?.classList ?? []);
}
function send(message: YoutubeInbound) {
  try { port?.postMessage(message); } catch { /* Reconnection resumes status delivery. */ }
}
function report() {
  if (!managed || !video || !videoId()) return;
  const ad = adShowing();
  const playing = started && !video.paused && !video.ended;
  if (!ad && audio && playing && document.hidden && Date.now() < startupAudioDeadline
    && (video.volume !== audio.volume / 100 || video.muted !== audio.muted)) {
    // YouTube can restore its own volume while initializing the watch player.
    applyAudio();
  }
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
function applyAudio() {
  if (!managed || !video || !audio) return;
  video.volume = audio.volume / 100;
  video.muted = audio.muted;
}
function onPlaying() {
  started = true;
  startupAudioDeadline ||= Date.now() + STARTUP_AUDIO_WINDOW_MS;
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
  if (video && shouldReportEnded({ ad: adShowing(), urlVideoId: videoId(), playingVideoId, duration: video.duration, currentTime: video.currentTime })) {
    send({ type: "yt-ended", videoId: playingVideoId });
  }
}
function attachVideo() {
  if (!managed) return;
  const found = document.querySelector<HTMLVideoElement>("video") ?? undefined;
  if (found === video) return;
  if (video) {
    video.removeEventListener("play", applyAudio);
    video.removeEventListener("playing", onPlaying);
    video.removeEventListener("pause", onPaused);
    video.removeEventListener("emptied", onPaused);
    video.removeEventListener("ended", onEnded);
    video.removeEventListener("loadedmetadata", onLoaded);
  }
  video = found;
  started = false;
  startupAudioDeadline = 0;
  playingVideoId = "";
  if (!video) return;
  if (!adShowing() && video.readyState >= 1) playingVideoId = videoId();
  video.addEventListener("play", applyAudio);
  video.addEventListener("playing", onPlaying);
  video.addEventListener("pause", onPaused);
  video.addEventListener("emptied", onPaused);
  video.addEventListener("ended", onEnded);
  video.addEventListener("loadedmetadata", onLoaded);
  applyAudio();
  if (wantsPlay) void play();
  report();
}
function onLoaded() {
  if (!managed) return;
  startupAudioDeadline = started ? Date.now() + STARTUP_AUDIO_WINDOW_MS : 0;
  if (!adShowing()) playingVideoId = videoId();
  if (wantsPlay) void play();
  else applyAudio();
  report();
}
function resolveSearch() {
  if (!managed) return;
  resolutionObserver?.disconnect();
  clearTimeout(resolutionTimer);
  const url = new URL(location.href);
  if (url.pathname !== "/results" || url.searchParams.get("tcjb") !== "resolve" || resolvedUrl === location.href) return;
  const requestedUrl = location.href;
  function find() {
    if (!managed) return;
    if (location.href !== requestedUrl) { resolutionObserver?.disconnect(); return; }
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>("ytd-video-renderer a#video-title")) {
      if (anchor.closest("ytd-ad-slot-renderer, ytd-promoted-video-renderer, ytd-in-feed-ad-layout-renderer, ytd-reel-shelf-renderer")) continue;
      const target = new URL(anchor.href, location.origin);
      const id = target.pathname === "/watch" ? target.searchParams.get("v") : undefined;
      if (!id || !/^[\w-]{11}$/.test(id)) continue;
      resolvedUrl = requestedUrl;
      send({ type: "yt-resolved", videoId: id });
      resolutionObserver?.disconnect();
      clearTimeout(resolutionTimer);
      return;
    }
  }
  resolutionObserver = new MutationObserver(find);
  resolutionObserver.observe(document.documentElement, { childList: true, subtree: true });
  resolutionTimer = setTimeout(() => resolutionObserver?.disconnect(), 8_000);
  find();
}
function connect() {
  try {
    port = chrome.runtime.connect({ name: "yt" });
    port.onMessage.addListener((message: YoutubeCommand) => {
      if (message.type === "yt-observe") {
        setManaged(message.active);
        if (managed) { attachVideo(); report(); resolveSearch(); }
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
    resolvedUrl = "";
    resolveSearch();
  } catch { reconnectTimer = setTimeout(connect, 2_000); }
}

document.addEventListener("yt-navigate-finish", () => { attachVideo(); report(); resolveSearch(); });
const videoObserver = new MutationObserver(attachVideo);
setInterval(() => { attachVideo(); report(); }, 1_000);
attachVideo();
connect();
