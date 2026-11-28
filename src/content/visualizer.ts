import { isVisualizerEmbed } from "../background/visualizer";
import { connectVisualizerSource } from "./visualizer-source";

const extensionOrigin = chrome.runtime.getURL("/").replace(/\/$/, "");
const ownEmbed = isVisualizerEmbed(location.href, location.ancestorOrigins, extensionOrigin);
if (ownEmbed) {
  const dispose = connectVisualizerSource(() => document.querySelector<HTMLVideoElement>("video") ?? undefined);
  window.addEventListener("pagehide", dispose, { once: true });
}
