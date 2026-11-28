import { EMBED_ORIGIN, embedCommand, embedListening, embedUrl, parseEmbedMessage } from "../shared/yt-embed";
import type { EmbedEvent, EmbedInfo } from "../shared/yt-embed";
import { DEFAULT_VOLUME, isVolume } from "../shared/volume";

export function createPanelEmbed(container: HTMLElement, report: (generation: number, event: EmbedEvent) => void) {
  let frame: HTMLIFrameElement | undefined;
  let frameGeneration: number | undefined;
  let generation = 0;
  let videoId = "";
  let confirmed = false;
  let reportedVideoId = "";
  let pendingEvents: { generation: number; videoId: string; event: Extract<EmbedEvent, { type: "error" | "blocked" }> }[] = [];
  let ready = false;
  let desiredPlay = false;
  let seek = 0;
  let pendingLoad = false;
  let state: EmbedInfo = {};
  let handshake: ReturnType<typeof setInterval> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let volume = DEFAULT_VOLUME;
  let muted = false;
  let sentAudio: { volume: number; muted: boolean; expires: number } | undefined;

  function send(func: string, args: unknown[] = []) {
    frame?.contentWindow?.postMessage(embedCommand(func, args), EMBED_ORIGIN);
  }
  function applyAudio() {
    if (!ready) return;
    sentAudio = { volume, muted, expires: Date.now() + 500 };
    send("setVolume", [volume]);
    send(muted ? "mute" : "unMute");
  }
  function receiveAudio(info: EmbedInfo) {
    if (!ready || (info.volume === undefined && info.muted === undefined)) return;
    const echo = sentAudio && Date.now() < sentAudio.expires ? sentAudio : undefined;
    const nextVolume = info.volume === undefined || (echo && Math.abs(info.volume - echo.volume) <= 1)
      ? volume : info.volume;
    const nextMuted = info.muted === undefined || info.muted === echo?.muted ? muted : info.muted;
    if (volume === nextVolume && muted === nextMuted) return;
    volume = nextVolume;
    muted = nextMuted;
    report(generation, { type: "volume", volume, muted });
  }
  function expectPlayback() {
    clearTimeout(watchdog);
    const token = generation;
    watchdog = setTimeout(() => {
      if (token !== generation || !frame || !desiredPlay || state.playerState === 1) return;
      report(generation, ready && confirmed ? { type: "blocked" } : { type: "error", code: 5 });
    }, 12_000);
  }
  function emitState() {
    if (!confirmed || !frame || state.playerState === undefined) return;
    report(generation, { type: "state", videoId, currentTime: state.currentTime ?? 0, duration: state.duration ?? 0,
      paused: state.playerState !== 1, ended: state.playerState === 0 });
  }
  function onMessage(event: MessageEvent) {
    if (!frame || event.source !== frame.contentWindow) return;
    const message = parseEmbedMessage(event.data, event.origin);
    if (!message) return;
    if (message.type === "error" || message.type === "blocked") {
      if (message.type === "blocked" && !desiredPlay) return;
      if (confirmed && reportedVideoId === videoId) {
        clearTimeout(watchdog);
        report(generation, message);
      } else {
        // Raw events carry no video ID. Preserve their identity at receipt so
        // confirmation of a newer video cannot relabel an older video's error.
        pendingEvents = pendingEvents.filter(pending => pending.event.type !== message.type);
        pendingEvents.push({ generation, videoId: reportedVideoId, event: message });
      }
      return;
    }
    if (message.type === "ready") {
      ready = true;
      clearInterval(handshake);
      for (const name of ["onStateChange", "onError", "onAutoplayBlocked"]) send("addEventListener", [name]);
      if (pendingLoad) {
        send(desiredPlay ? "loadVideoById" : "cueVideoById", [{ videoId, startSeconds: seek }]);
        pendingLoad = false;
      }
      if (seek > 0) send("seekTo", [seek, true]);
      applyAudio();
      send(desiredPlay ? "playVideo" : "pauseVideo");
      return;
    }
    if (message.type === "info") {
      if (message.info.videoId) {
        const previouslyConfirmed = confirmed;
        reportedVideoId = message.info.videoId;
        confirmed = reportedVideoId === videoId;
        if (!confirmed) {
          pendingEvents = [];
          state = {};
          return;
        }
        // Loading can reset YouTube's audio settings after the load command.
        if (!previouslyConfirmed) applyAudio();
        const pending = pendingEvents;
        pendingEvents = [];
        for (const entry of pending) {
          if (entry.generation === generation && entry.generation === frameGeneration && entry.videoId === videoId
            && (entry.event.type !== "blocked" || desiredPlay)) {
            clearTimeout(watchdog);
            report(generation, entry.event);
          }
        }
      }
      if (!confirmed) return;
      receiveAudio(message.info);
      state = { ...state, ...message.info };
    } else {
      if (!confirmed) return;
      state.playerState = message.state;
    }
    if (state.playerState === 1) clearTimeout(watchdog);
    emitState();
  }
  window.addEventListener("message", onMessage);

  function stop() {
    desiredPlay = false;
    clearInterval(handshake);
    clearTimeout(watchdog);
    frame?.remove();
    frame = undefined;
    frameGeneration = undefined;
    ready = false;
    sentAudio = undefined;
    confirmed = false;
    reportedVideoId = "";
    pendingEvents = [];
    pendingLoad = false;
    state = {};
  }
  return {
    load(nextGeneration: number, nextVideoId: string, position: number, playing = true, nextVolume = volume, nextMuted = muted) {
      generation = nextGeneration;
      videoId = nextVideoId;
      seek = Math.max(0, position);
      confirmed = false;
      pendingEvents = [];
      state = {};
      desiredPlay = playing;
      if (isVolume(nextVolume)) volume = nextVolume;
      muted = nextMuted;
      if (frame) {
        if (ready) {
          send(playing ? "loadVideoById" : "cueVideoById", [{ videoId, startSeconds: seek }]);
          applyAudio();
        }
        else pendingLoad = true;
      } else {
        stop();
        desiredPlay = playing;
        reportedVideoId = videoId;
        frameGeneration = generation;
        frame = document.createElement("iframe");
        frame.title = "YouTube 動画プレーヤー";
        frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
        frame.allowFullscreen = true;
        frame.referrerPolicy = "strict-origin-when-cross-origin";
        const url = new URL(embedUrl(videoId, location.origin));
        url.searchParams.set("autoplay", playing ? "1" : "0");
        url.searchParams.set("start", String(Math.floor(seek)));
        frame.src = url.href;
        container.replaceChildren(frame);
        const listen = () => frame?.contentWindow?.postMessage(embedListening(), EMBED_ORIGIN);
        frame.addEventListener("load", listen);
        handshake = setInterval(listen, 250);
      }
      expectPlayback();
    },
    command(cmd: "play" | "pause" | "seek" | "volume" | "mute", value?: number) {
      if (cmd === "volume" || cmd === "mute") {
        if (cmd === "volume") { if (!isVolume(value)) return; volume = value; }
        else { if (value !== 0 && value !== 1) return; muted = value === 1; }
        applyAudio();
        return;
      }
      if (cmd === "seek") {
        if (typeof value === "number" && Number.isFinite(value)) {
          seek = Math.max(0, value);
          send("seekTo", [seek, true]);
        }
        return;
      }
      desiredPlay = cmd === "play";
      if (desiredPlay) applyAudio();
      send(desiredPlay ? "playVideo" : "pauseVideo");
      if (desiredPlay) expectPlayback();
      else clearTimeout(watchdog);
    },
    stop,
    dispose() { stop(); window.removeEventListener("message", onMessage); },
  };
}
