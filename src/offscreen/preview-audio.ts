import type { GlobalAiOffer, GlobalAiPreviewEvent, GlobalAiPreviewRequest } from "../shared/global-ai";
import { GLOBAL_AI_ID } from "../shared/global-ai";
import { createLocalAudio } from "./local-audio";

interface PreviewSource {
  preview(peer: string, gid: string): Promise<{ offer: GlobalAiOffer; audio: Blob }>;
  cancelPreview(): void;
}

const tokenPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function createPreviewAudio(source: () => PreviewSource | undefined, notify: (event: GlobalAiPreviewEvent) => void, makeAudio?: () => HTMLAudioElement) {
  let active: { token: string; generation: number; volume: number; muted: boolean; loading: boolean } | undefined;
  let generation = 0;
  const eventHeader = (token: string) => ({ target: "background", type: "global-ai-audio-event", token } as const);
  const audio = createLocalAudio(({ target, type, generation, id, ...event }) => {
    if (active?.token !== id || active.generation !== generation) return;
    notify({ ...eventHeader(id), ...event });
    if (event.event === "error" || (event.event === "state" && event.ended)) reset();
  }, undefined, makeAudio, id => tokenPattern.test(id));

  function reset() {
    const previous = active;
    active = undefined;
    audio.stop();
    source()?.cancelPreview();
    if (previous) notify({ ...eventHeader(previous.token), event: "stopped" });
  }

  return {
    get media() { return active && audio.media; },
    reset,
    async command(message: GlobalAiPreviewRequest) {
      if (message.cmd === "stop") {
        if (!message.token || message.token === active?.token) reset();
        return;
      }
      if (message.cmd === "load") {
        const network = source();
        if (!network || !tokenPattern.test(message.token) || !GLOBAL_AI_ID.test(message.gid)) throw new Error();
        reset();
        const request = { token: message.token, generation: ++generation, volume: message.volume, muted: message.muted, loading: true };
        active = request;
        try {
          const { audio: blob } = await network.preview(message.peer, message.gid);
          if (active !== request) throw new Error();
          request.loading = false;
          await audio.command({ target: "offscreen", type: "local-audio", generation, cmd: "load", id: request.token,
            position: 0, playing: true, volume: request.volume, muted: request.muted },
          async () => blob);
        } catch (error) {
          if (active === request) reset();
          throw error;
        }
        return;
      }
      if (!active || message.token !== active.token) return;
      const { cmd, value } = message;
      if (cmd === "volume" && typeof value === "number") active.volume = value;
      if (cmd === "mute") active.muted = Boolean(value);
      if (!active.loading) await audio.command({ target: "offscreen", type: "local-audio", generation, cmd, value });
    },
  };
}
