import type { GlobalAiOffer, GlobalAiPreviewEvent, GlobalAiPreviewView } from "../shared/global-ai";

const previewTokenKey = "globalAiPreviewToken";

export function createPreviewPlayer(changed: () => void) {
  let active: { token: string; state: GlobalAiPreviewView; needsGesture: boolean } | undefined;

  function send(cmd: "stop" | "play" | "pause" | "seek" | "volume" | "mute", token: string, value?: number) {
    return chrome.runtime.sendMessage({ target: "offscreen", type: "global-ai-audio", cmd, token, value });
  }

  async function finish(token: string) {
    if (token !== active?.token) return;
    active = undefined;
    changed();
    await chrome.storage.session.remove([previewTokenKey]).catch(() => {});
  }

  return {
    get current() { return active; },
    async discardPreviousWorkerPreview() {
      const session = await chrome.storage.session.get<{ globalAiPreviewToken?: string }>(previewTokenKey);
      const token = session.globalAiPreviewToken;
      if (!token) return;
      await send("stop", token).catch(() => {});
      await chrome.storage.session.remove([previewTokenKey]);
    },
    async begin(offer: GlobalAiOffer) {
      const token = crypto.randomUUID();
      await chrome.storage.session.set({ [previewTokenKey]: token });
      active = { token, needsGesture: false, state: { title: offer.title, playing: false, position: 0,
        duration: offer.durationSec ?? 0, loading: true } };
      changed();
      return token;
    },
    finish,
    async stop() {
      const token = active?.token;
      if (!token) return;
      await finish(token);
      await send("stop", token).catch(() => {});
    },
    async audio(cmd: "play" | "pause" | "seek" | "volume" | "mute", value?: number) {
      if (!active || (active.state.loading && cmd !== "volume" && cmd !== "mute")) return;
      const { token } = active;
      const result = await send(cmd, token, value).catch(() => undefined);
      if (result?.ok !== true) await finish(token);
    },
    async handle(message: GlobalAiPreviewEvent) {
      if (message.token !== active?.token) return;
      if (message.event === "stopped" || message.event === "error" || (message.event === "state" && message.ended)) {
        await finish(message.token);
      } else {
        active.state.loading = false;
        active.needsGesture = message.event === "blocked";
        if (message.event === "state") {
          const { playing, position, duration } = message;
          Object.assign(active.state, { playing, position, duration });
        } else active.state.playing = false;
        changed();
      }
    },
  };
}
