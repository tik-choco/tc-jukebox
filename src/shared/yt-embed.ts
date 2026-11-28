import { isVolume } from "./volume";

export const EMBED_ORIGIN = "https://www.youtube-nocookie.com";
export type EmbedEvent =
  | { type: "state"; currentTime: number; duration: number; paused: boolean; ended: boolean; videoId: string }
  | { type: "volume"; volume: number; muted: boolean }
  | { type: "blocked" }
  | { type: "error"; code: number };
export interface EmbedInfo {
  currentTime?: number;
  duration?: number;
  playerState?: number;
  videoId?: string;
  volume?: number;
  muted?: boolean;
}
export type EmbedMessage =
  | { type: "ready" }
  | { type: "info"; info: EmbedInfo }
  | { type: "stateChange"; state: number }
  | Extract<EmbedEvent, { type: "blocked" | "error" }>;

const VIDEO_ID = /^[\w-]{11}$/;
const STATES = new Set([-1, 0, 1, 2, 3, 5]);

export function embedUrl(videoId: string, origin: string): string {
  if (!VIDEO_ID.test(videoId) || !/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) throw new Error("Invalid embed identity");
  const url = new URL(`/embed/${videoId}`, EMBED_ORIGIN);
  url.search = new URLSearchParams({ enablejsapi: "1", playsinline: "1", origin, autoplay: "1", rel: "0" }).toString();
  return url.href;
}

export function embedCommand(func: string, args: unknown[] = []): string {
  const allowed = ["playVideo", "pauseVideo", "seekTo", "loadVideoById", "cueVideoById", "addEventListener", "setVolume", "mute", "unMute"];
  if (!allowed.includes(func)) throw new Error("Unsupported embed command");
  return JSON.stringify({ event: "command", func, args, id: "tc-jukebox" });
}

export function embedListening(): string {
  return JSON.stringify({ event: "listening", id: "tc-jukebox", channel: "widget" });
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** The caller also checks MessageEvent.source against its current iframe window. */
export function parseEmbedMessage(data: unknown, origin: string): EmbedMessage | undefined {
  if (origin !== EMBED_ORIGIN) return;
  if (typeof data === "string") {
    if (data.length > 100_000) return;
    try { data = JSON.parse(data); } catch { return; }
  }
  const message = object(data);
  if (!message) return;
  if (message.event === "onReady") return { type: "ready" };
  if (message.event === "onAutoplayBlocked") return { type: "blocked" };
  if (message.event === "onError" && typeof message.info === "number" && Number.isSafeInteger(message.info) && message.info > 0) {
    return { type: "error", code: message.info };
  }
  if (message.event === "onStateChange" && typeof message.info === "number" && STATES.has(message.info)) {
    return { type: "stateChange", state: message.info };
  }
  if (message.event !== "infoDelivery" && message.event !== "initialDelivery") return;
  const raw = object(message.info);
  if (!raw) return;
  const info: EmbedInfo = {};
  for (const key of ["currentTime", "duration"] as const) {
    if (typeof raw[key] === "number" && Number.isFinite(raw[key]) && raw[key] >= 0) info[key] = raw[key];
  }
  if (typeof raw.playerState === "number" && STATES.has(raw.playerState)) info.playerState = raw.playerState;
  if (isVolume(raw.volume)) info.volume = raw.volume;
  if (typeof raw.muted === "boolean") info.muted = raw.muted;
  const video = object(raw.videoData);
  if (typeof video?.video_id === "string" && VIDEO_ID.test(video.video_id)) info.videoId = video.video_id;
  if (Object.keys(info).length) return { type: "info", info };
}
