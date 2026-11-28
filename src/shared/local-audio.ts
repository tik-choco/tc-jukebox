export type LocalAudioRequest = { target: "offscreen"; type: "local-audio"; generation: number } & (
  | { cmd: "load"; id: string; position: number; playing: boolean; volume: number; muted: boolean }
  | { cmd: "play" | "pause" | "seek" | "volume" | "mute" | "stop"; value?: number }
);

export type LocalAudioEvent = { target: "background"; type: "local-audio-event"; generation: number; id: string } & (
  | { event: "state"; position: number; duration: number; playing: boolean; ended: boolean }
  | { event: "blocked" | "error" }
);
