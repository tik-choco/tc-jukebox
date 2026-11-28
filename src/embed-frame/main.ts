import type { PanelInbound, PanelOutbound } from "../shared/messages";
import { overlayFrameKey } from "../shared/overlay-frame";
import { createPanelEmbed } from "../panel/embed";
import { guardPanelVisibility } from "../panel/visibility";
import "./style.css";

/** This page accepts commands solely through its extension runtime connection. */
export function connectOverlayFrame(container: HTMLElement, key: string) {
  let port: chrome.runtime.Port | undefined;
  let generation = -1;
  let pendingPlay = false;
  const notice = document.createElement("p");
  notice.textContent = "動画を表示すると再生できます";
  notice.setAttribute("role", "status");
  notice.hidden = true;
  container.parentElement!.append(notice);
  const player = createPanelEmbed(container, (token, event) => {
    embed.observe(event);
    send({ type: "panel-event", generation: token, event });
  });
  const embed = guardPanelVisibility(container, notice, player, token => {
    send({ type: "panel-event", generation: token, event: { type: "error", code: 5 } });
  });
  function send(message: PanelInbound) {
    try { port?.postMessage(message); } catch { stop(); }
  }
  function stop() {
    const connection = port;
    port = undefined;
    embed.stop();
    player.dispose();
    connection?.disconnect();
  }
  function receive(message: PanelOutbound) {
    if (message.type === "embed-stop") {
      generation = message.generation;
      pendingPlay = false;
      embed.stop();
      send({ type: "panel-stopped", generation });
    } else if (message.type === "embed-load") {
      if (!Number.isSafeInteger(message.generation) || message.generation < generation) return;
      generation = message.generation;
      pendingPlay = document.hidden && message.playing !== false;
      try { embed.load(generation, message.videoId, message.position, pendingPlay ? false : message.playing, message.volume, message.muted); }
      catch { send({ type: "panel-event", generation, event: { type: "error", code: 5 } }); }
    } else if (message.type === "embed-command" && message.generation === generation) {
      if (message.cmd === "play") {
        pendingPlay = document.hidden && message.allowHidden !== true;
        if (pendingPlay) return;
      } else if (message.cmd === "pause") pendingPlay = false;
      embed.command(message.cmd, message.value);
    }
  }
  function visibilityChanged() {
    // The owner overlay reports hidden state to the background, which pauses and
    // either transfers ownership or explicitly grants hidden playback after 1.5s.
    if (!document.hidden && pendingPlay) { pendingPlay = false; embed.command("play"); }
  }
  try {
    port = chrome.runtime.connect({ name: `overlay-frame:${key}` });
    port.onMessage.addListener(receive);
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      stop();
    });
    send({ type: "panel-ready" });
  } catch { stop(); }
  window.addEventListener("pagehide", stop, { once: true });
  document.addEventListener("visibilitychange", visibilityChanged);
  return () => {
    document.removeEventListener("visibilitychange", visibilityChanged);
    window.removeEventListener("pagehide", stop);
    stop();
  };
}

const key = overlayFrameKey(location.hash);
const video = document.getElementById("video");
if (key && video) connectOverlayFrame(video, key);
