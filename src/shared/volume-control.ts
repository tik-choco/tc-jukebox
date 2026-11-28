import type { PlayerCommand } from "./messages";
import { DEFAULT_VOLUME, VOLUME_STEP } from "./volume";

export const volumeControlStyles = `
  .volume-control { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .volume-control .volume-mute { appearance: none; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 34px; height: 34px; padding: 6px; border: 0; border-radius: 8px; background: transparent; color: inherit; cursor: pointer; }
  .volume-mute svg { width: 20px; height: 20px; }
  .volume-slider { width: 76px; min-width: 0; margin: 0; accent-color: #b7a3ff; cursor: pointer; }
  .volume-control :focus-visible { outline: 2px solid #b7a3ff; outline-offset: 2px; }
  .volume-collapsible { gap: 0; }
  .volume-collapsible .volume-slider { width: 0; opacity: 0; visibility: hidden; transition: width var(--dur, 220ms) var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)), opacity var(--dur-fast, 120ms) var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1)), visibility var(--dur, 220ms); }
  .volume-collapsible:hover .volume-slider, .volume-collapsible:focus-within .volume-slider { width: 76px; opacity: 1; visibility: visible; }
  @media (any-hover: none), (pointer: coarse) { .volume-collapsible .volume-slider { width: 76px; opacity: 1; visibility: visible; } }
  @media (prefers-reduced-motion: reduce) { .volume-collapsible .volume-slider { transition: none; } }
`;

/** Shared controls keep keyboard, pointer and accessibility behavior identical. */
export function createVolumeControl(
  send: (cmd: PlayerCommand, value?: number) => void,
  options: { collapsible?: boolean; iconOnly?: boolean } = {},
) {
  const element = document.createElement("div");
  element.className = `volume-control${options.collapsible ? " volume-collapsible" : ""}`;
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "音量調整");
  const mute = document.createElement("button");
  mute.type = "button";
  mute.className = "volume-mute";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.append(path);
  mute.append(svg);
  const slider = document.createElement("input");
  slider.type = "range";
  slider.className = "volume-slider";
  slider.min = "0";
  slider.max = "100";
  slider.step = "1";
  slider.setAttribute("aria-label", "音量");
  element.append(mute);
  if (!options.iconOnly) element.append(slider);

  let volume = DEFAULT_VOLUME;
  let muted = false;
  let lastSent = -Infinity;
  let pending: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let localTimer: ReturnType<typeof setTimeout> | undefined;
  let receivedVolume: number | undefined;

  function paint() {
    slider.value = String(volume);
    slider.setAttribute("aria-valuetext", `${volume}%`);
    mute.title = muted ? "ミュートを解除" : "ミュート";
    mute.setAttribute("aria-label", mute.title);
    mute.setAttribute("aria-pressed", String(muted));
    path.setAttribute("d", `M11 5 6 9H3v6h3l5 4Z ${muted || volume === 0 ? "m5 4 5 6m0-6-5 6" : "M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"}`);
  }
  function flush() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (pending === undefined) return;
    const value = pending;
    pending = undefined;
    lastSent = Date.now();
    send("volume", value);
  }
  function change(value: number, throttle = false) {
    volume = Math.max(0, Math.min(100, value));
    if (localTimer !== undefined) clearTimeout(localTimer);
    localTimer = setTimeout(() => {
      localTimer = undefined;
      if (pending === undefined && receivedVolume !== undefined) {
        volume = receivedVolume;
        paint();
      }
    }, 1000);
    paint();
    pending = volume;
    if (timer !== undefined) clearTimeout(timer);
    const wait = throttle ? Math.max(0, 100 - (Date.now() - lastSent)) : 0;
    if (wait) timer = setTimeout(flush, wait);
    else flush();
  }
  mute.addEventListener("click", () => {
    muted = !muted;
    paint();
    send("mute");
  });
  mute.addEventListener("wheel", event => {
    if (!event.deltaY) return;
    event.preventDefault();
    event.stopPropagation();
    change(volume + (event.deltaY < 0 ? VOLUME_STEP : -VOLUME_STEP));
  }, { passive: false });
  slider.addEventListener("input", () => change(Number(slider.value), true));
  for (const type of ["change", "pointerup", "keyup", "blur"]) slider.addEventListener(type, flush);
  slider.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowDown", "ArrowRight", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    change(volume + (["ArrowLeft", "ArrowDown"].includes(event.key) ? -VOLUME_STEP : VOLUME_STEP));
  });
  // Keep the mini-player's pill and drag handles outside control gestures.
  for (const type of ["pointerdown", "click"]) element.addEventListener(type, event => event.stopPropagation());
  paint();
  return {
    element,
    flush,
    update(value = DEFAULT_VOLUME, isMuted = false) {
      receivedVolume = value;
      if (pending === undefined && (localTimer === undefined || value === volume)) {
        if (localTimer !== undefined) clearTimeout(localTimer);
        localTimer = undefined;
        volume = value;
      }
      muted = isMuted;
      paint();
    },
    destroy() {
      flush();
      if (localTimer !== undefined) clearTimeout(localTimer);
      localTimer = undefined;
    },
  };
}
