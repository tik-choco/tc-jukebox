import { vi } from "vitest";
import type { createPlayerController } from "../src/background/player";
import type { EmbedEvent } from "../src/shared/yt-embed";

export async function attachPanel(player: ReturnType<typeof createPlayerController>, post = vi.fn()) {
  let generation = 0;
  const port = { postMessage(message: { type: string; generation: number }) {
    post(message);
    if (message.type === "embed-load") generation = message.generation;
    if (message.type === "embed-stop") player.panelStopped(port, message.generation);
  } } as chrome.runtime.Port;
  await player.panelReady(port, true);
  const event = (value: EmbedEvent) => player.handleEmbed(port, generation, value);
  return { post, event, end: (videoId: string) => event({ type: "state", videoId, currentTime: 100, duration: 100, paused: true, ended: true }) };
}
