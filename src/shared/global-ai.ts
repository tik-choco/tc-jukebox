import type { AiSong } from "./ai-songs";
import type { LocalAudioEvent } from "./local-audio";

export { MAX_GLOBAL_AI_SONG_BYTES } from "./ai-songs";
export const GLOBAL_AI_ID = /^g:[A-Za-z0-9_-]{22}$/;

export type GlobalAiSong = Pick<AiSong, "id" | "partId" | "title" | "mime" | "bytes" | "durationSec" | "globalShare" | "source">;

export interface GlobalAiOffer {
  peer: string;
  gid: string;
  title: string;
  mime: AiSong["mime"];
  bytes: number;
  durationSec?: number;
}

export type GlobalAiCatalogView = { type: "global-ai-catalog"; songs: GlobalAiOffer[] };
export type GlobalAiDashboardRequest = { target: "background" } & (
  | { type: "ai-song-global-share"; id: string; globalShare: boolean }
  | { type: "global-ai-preview" | "global-ai-hide"; peer: string; gid: string }
);
export type GlobalAiPreviewRequest = { target: "offscreen"; type: "global-ai-audio" } & (
  | { cmd: "load"; token: string; peer: string; gid: string; volume: number; muted: boolean }
  | { cmd: "stop"; token?: string }
  | { cmd: "play" | "pause" | "seek" | "volume" | "mute"; token: string; value?: number }
);
export type GlobalAiPreviewEvent = { target: "background"; type: "global-ai-audio-event"; token: string } & (
  | Omit<Extract<LocalAudioEvent, { event: "state" }>, "target" | "type" | "id" | "generation">
  | { event: "blocked" | "error" | "stopped" }
);
export type GlobalAiPreviewView = { title: string; playing: boolean; position: number; duration: number; loading: boolean };
