import { EMBED_ORIGIN, embedCommand, embedListening, embedUrl, parseEmbedMessage } from "../shared/yt-embed";
import type { EmbedEvent, EmbedInfo } from "../shared/yt-embed";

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

  function send(func: string, args: unknown[] = []) {
    frame?.contentWindow?.postMessage(embedCommand(func, args), EMBED_ORIGIN);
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
      send(desiredPlay ? "playVideo" : "pauseVideo");
      return;
    }
    if (message.type === "info") {
      if (message.info.videoId) {
        reportedVideoId = message.info.videoId;
        confirmed = reportedVideoId === videoId;
        if (!confirmed) {
          pendingEvents = [];
          state = {};
          return;
        }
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
    confirmed = false;
    reportedVideoId = "";
    pendingEvents = [];
    pendingLoad = false;
    state = {};
  }
  return {
    load(nextGeneration: number, nextVideoId: string, position: number, playing = true) {
      generation = nextGeneration;
      videoId = nextVideoId;
      seek = Math.max(0, position);
      confirmed = false;
      pendingEvents = [];
      state = {};
      desiredPlay = playing;
      if (frame) {
        if (ready) send(playing ? "loadVideoById" : "cueVideoById", [{ videoId, startSeconds: seek }]);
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
    command(cmd: "play" | "pause" | "seek", value?: number) {
      if (cmd === "seek") {
        if (typeof value === "number" && Number.isFinite(value)) {
          seek = Math.max(0, value);
          send("seekTo", [seek, true]);
        }
        return;
      }
      desiredPlay = cmd === "play";
      send(desiredPlay ? "playVideo" : "pauseVideo");
      if (desiredPlay) expectPlayback();
      else clearTimeout(watchdog);
    },
    stop,
    dispose() { stop(); window.removeEventListener("message", onMessage); },
  };
}
