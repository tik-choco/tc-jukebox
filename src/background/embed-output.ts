import { localizedError } from "../shared/localized-message";
import { DEFAULT_VOLUME } from "../shared/volume";

/** Owns the visible panel connection and confirms teardown before switching outputs. */
export function createEmbedOutput() {
  let panel: chrome.runtime.Port | undefined;
  let loaded = false;
  let stopWaiter: { port: chrome.runtime.Port; generation: number; finish(): void } | undefined;

  function post(message: unknown) {
    if (!panel) throw localizedError("embedOutputTheSidePanelIsClosed");
    panel.postMessage(message);
  }

  return {
    get available() { return panel !== undefined; },
    owns(port: chrome.runtime.Port) { return panel === port; },
    async attach(port: chrome.runtime.Port, generation: number) {
      if (panel === port) return;
      await this.stop(generation);
      panel = port;
    },
    load(generation: number, videoId: string, position: number, playing: boolean, volume = DEFAULT_VOLUME, muted = false) {
      post({ type: "embed-load", generation, videoId, position, playing, volume, muted });
      loaded = true;
    },
    command(generation: number, cmd: "play" | "pause" | "seek" | "volume" | "mute", value?: number) {
      post({ type: "embed-command", generation, cmd, value });
    },
    stopped(port: chrome.runtime.Port, generation: number) {
      if (stopWaiter?.port === port && stopWaiter.generation === generation) stopWaiter.finish();
    },
    disconnected(port: chrome.runtime.Port) {
      if (stopWaiter?.port === port) stopWaiter.finish();
    },
    detach(port: chrome.runtime.Port) {
      if (panel !== port) return false;
      this.disconnected(port);
      panel = undefined;
      loaded = false;
      return true;
    },
    async stop(generation: number) {
      if (!panel || !loaded) return;
      const port = panel;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          stopWaiter = undefined;
          reject(localizedError("embedOutputCouldNotConfirmThatTheEmbeddedPlayerStopped"));
        }, 3_000);
        stopWaiter = {
          port, generation,
          finish() { clearTimeout(timer); stopWaiter = undefined; loaded = false; resolve(); },
        };
        try { port.postMessage({ type: "embed-stop", generation }); }
        catch { stopWaiter.finish(); }
      });
    },
  };
}
