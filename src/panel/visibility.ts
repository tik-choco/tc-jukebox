import type { createPanelEmbed } from "./embed";
import type { EmbedEvent } from "../shared/yt-embed";
import { DEFAULT_VOLUME, isVolume } from "../shared/volume";

/** Keep playback inside the part of the video region that is actually visible. */
export function guardPanelVisibility(
  video: HTMLElement, notice: HTMLElement, embed: ReturnType<typeof createPanelEmbed>, onLoadError: (generation: number) => void,
) {
  let available = false;
  let loaded = false;
  let wantsPlay = false;
  let awaitingPlayback = false;
  let pending: { generation: number; videoId: string; position: number } | undefined;
  let volume = DEFAULT_VOLUME;
  let muted = false;

  function start(generation: number, videoId: string, position: number) {
    loaded = true;
    try { embed.load(generation, videoId, position, wantsPlay, volume, muted); }
    catch {
      loaded = false;
      wantsPlay = false;
      awaitingPlayback = false;
      onLoadError(generation);
    }
  }
  function measure() {
    const rect = video.getBoundingClientRect();
    const panel = video.parentElement!.getBoundingClientRect();
    const width = Math.min(rect.right, panel.right, window.innerWidth) - Math.max(rect.left, panel.left, 0);
    const height = Math.min(rect.bottom, panel.bottom, window.innerHeight) - Math.max(rect.top, panel.top, 0);
    const next = width >= 200 && height >= 200;
    notice.hidden = next;
    video.classList.toggle("too-small", !next);
    if (next === available) return;
    available = next;
    if (!available) {
      if (loaded) embed.command("pause");
    } else if (pending) {
      const { generation, videoId, position } = pending;
      pending = undefined;
      start(generation, videoId, position);
    } else if (loaded && wantsPlay) embed.command("play");
  }
  const observer = new ResizeObserver(measure);
  observer.observe(video);
  observer.observe(video.parentElement!);
  observer.observe(document.documentElement);
  window.addEventListener("resize", measure);
  measure();

  return {
    load(generation: number, videoId: string, position: number, playing = true, nextVolume = volume, nextMuted = muted) {
      // Measuring this new request must not revive the preceding video.
      pending = undefined;
      loaded = false;
      measure();
      wantsPlay = playing;
      volume = nextVolume;
      muted = nextMuted;
      awaitingPlayback = playing;
      if (available) {
        start(generation, videoId, position);
      } else {
        embed.stop();
        loaded = false;
        pending = { generation, videoId, position };
      }
    },
    command(cmd: "play" | "pause" | "seek" | "volume" | "mute", value?: number) {
      if (cmd === "volume" || cmd === "mute") {
        if (cmd === "volume" && isVolume(value)) volume = value;
        else if (cmd === "mute" && (value === 0 || value === 1)) muted = value === 1;
        else return;
        if (loaded) embed.command(cmd, value);
        return;
      }
      if (cmd === "seek") {
        if (pending && typeof value === "number" && Number.isFinite(value)) pending.position = Math.max(0, value);
        else if (loaded) embed.command(cmd, value);
        return;
      }
      wantsPlay = cmd === "play";
      awaitingPlayback = wantsPlay;
      if (loaded) embed.command(available && wantsPlay ? "play" : "pause");
    },
    observe(event: EmbedEvent) {
      if (event.type === "state") {
        if (available && (!awaitingPlayback || !event.paused || event.ended)) {
          wantsPlay = !event.paused;
          awaitingPlayback = false;
        }
        else if (!event.paused) embed.command("pause");
      } else if (event.type === "blocked") { wantsPlay = false; awaitingPlayback = false; }
    },
    stop() {
      pending = undefined;
      loaded = false;
      wantsPlay = false;
      awaitingPlayback = false;
      embed.stop();
    },
  };
}
