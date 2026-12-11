import { localizedMessage as t } from "./localized-message";
import type { PlayerCommand } from "./messages";
import { Volume1, Volume2, VolumeX } from "lucide";
import { bindSliderMotion } from "./motion";
import { createIcon } from "./icons";
import { DEFAULT_VOLUME, VOLUME_STEP } from "./volume";

export const volumeControlStyles = `
  .volume-control { display: inline-flex; align-items: center; gap: .375rem; flex-shrink: 0; }
  .volume-control .volume-mute { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 2.125rem; height: 2.125rem; padding: .375rem; border: 0; }
  .volume-control .volume-mute:not([aria-pressed="true"]):enabled { color: inherit; }
  .volume-mute svg { width: 20px; height: 20px; }
  .volume-range { display: inline-flex; align-items: center; gap: .25rem; }
  .volume-end { width: .875rem; height: .875rem; flex-shrink: 0; color: inherit; }
  .volume-slider {
    appearance: none; width: 4.75rem; min-width: 0; min-height: var(--target-size);
    padding: 0; border: 0; margin: 0; background: transparent; cursor: pointer;
    --slider-fill: var(--color-primary-text);
  }
  .glass .volume-slider { --slider-fill: var(--glass-on-action); }
  .volume-slider::-webkit-slider-runnable-track {
    height: 8px; border-radius: var(--shape-full);
    background: linear-gradient(to right, var(--slider-fill) var(--volume-progress), var(--color-secondary-container) var(--volume-progress));
  }
  .volume-slider::-webkit-slider-thumb {
    appearance: none; width: 4px; height: 24px; margin-top: -8px;
    border-radius: var(--shape-full); background: var(--slider-fill);
    box-shadow: 0 0 0 6px color-mix(in srgb, var(--slider-fill) var(--state-opacity, 0%), transparent);
    transition: box-shadow var(--duration-short-2) var(--ease-standard);
  }
  .volume-slider:enabled:hover { --state-opacity: var(--state-hover); }
  .volume-slider:enabled:focus-visible { --state-opacity: var(--state-focus); }
  .volume-slider:enabled:active { --state-opacity: var(--state-pressed); }
  .volume-slider:disabled { opacity: var(--state-disabled-content); cursor: default; }
  .volume-collapsible { position: relative; gap: 0; }
  .volume-collapsible .volume-range {
    position: absolute; bottom: calc(100% + 4px); left: 50%; translate: calc(-50% + var(--volume-popover-shift, 0px)) 0; z-index: 2;
    width: max-content; min-width: 7rem; padding: .25rem .5rem;
    background: var(--color-surface-container-high); border: 1px solid var(--color-outline-variant);
    border-radius: var(--shape-full); box-shadow: 0 2px 8px var(--glass-shadow);
    opacity: 0; visibility: hidden;
    transition: opacity var(--duration-short-2) var(--ease-emphasized-decelerate) 150ms, visibility 0s linear calc(150ms + var(--duration-short-2));
  }
  .volume-collapsible .volume-range::after { content: ""; position: absolute; left: 0; right: 0; top: 100%; height: 8px; }
  .volume-collapsible:hover .volume-range, .volume-collapsible:focus-within .volume-range {
    opacity: 1; visibility: visible;
    transition: opacity var(--duration-short-2) var(--ease-emphasized-decelerate) 0s, visibility 0s linear 0s;
  }
  @media (any-hover: none), (pointer: coarse) {
    .volume-collapsible .volume-range {
      position: static; translate: none; z-index: auto; width: 7rem; min-width: 0; padding: 0;
      background: transparent; border: 0; box-shadow: none; opacity: 1; visibility: visible; transition: none;
    }
    .volume-collapsible .volume-range::after { content: none; }
  }
  @media (pointer: coarse) { .volume-slider { min-width: var(--target-size); } }
  @media (forced-colors: active) {
    .volume-collapsible .volume-range { background: Canvas; border-color: CanvasText; }
    .volume-slider, .glass .volume-slider { forced-color-adjust: none; --slider-fill: Highlight; --color-secondary-container: GrayText; }
  }
  @media (prefers-reduced-motion: reduce) {
    .volume-collapsible .volume-range { transition: opacity 0s linear 150ms, visibility 0s linear 150ms; }
    .volume-collapsible:hover .volume-range, .volume-collapsible:focus-within .volume-range { transition: opacity 0s linear 0s, visibility 0s linear 0s; }
  }
`;

/** false (or a promise of false / a rejection) means the command was not delivered. */
export type VolumeSend = (cmd: PlayerCommand, value?: number) => boolean | void | Promise<boolean | void>;

/** Shared controls keep keyboard, pointer and accessibility behavior identical. */
export function createVolumeControl(
  send: VolumeSend,
  options: { collapsible?: boolean; iconOnly?: boolean } = {},
) {
  const element = document.createElement("div");
  element.className = `volume-control${options.collapsible ? " volume-collapsible" : ""}`;
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", t("volumeControlVolumeControls"));
  const mute = document.createElement("button");
  mute.type = "button";
  mute.className = "volume-mute text";
  const slider = document.createElement("input");
  slider.type = "range";
  slider.className = "volume-slider motion-slider";
  const stopThumbMotion = options.iconOnly ? undefined : bindSliderMotion(slider, { inset: 2 });
  slider.min = "0";
  slider.max = "100";
  slider.step = "1";
  slider.setAttribute("aria-label", t("volumeControlVolume"));
  element.append(mute);
  if (!options.iconOnly) {
    const range = document.createElement("span");
    range.className = "volume-range";
    const ends = [Volume1, Volume2].map(icon => createIcon(icon, { className: "volume-end" }));
    range.append(ends[0], slider, ends[1]);
    element.append(range);
    if (options.collapsible) {
      function positionPopover() {
        const player = element.closest<HTMLElement>(".player");
        if (!player) return;
        range.style.setProperty("--volume-popover-shift", "0px");
        const bounds = player.getBoundingClientRect();
        const popover = range.getBoundingClientRect();
        const left = bounds.left + player.clientLeft;
        const right = left + player.clientWidth;
        const shift = Math.max(left - popover.left, Math.min(0, right - popover.right));
        range.style.setProperty("--volume-popover-shift", `${shift}px`);
      }
      mute.addEventListener("pointerenter", positionPopover);
      element.addEventListener("focusin", positionPopover);
    }
  }

  let volume = DEFAULT_VOLUME;
  let muted = false;
  let lastSent = -Infinity;
  let pending: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let localTimer: ReturnType<typeof setTimeout> | undefined;
  // Relative steps (wheel, arrow keys) need a received volume as their baseline.
  let known = false;
  // Values sent during the current unconfirmed operation; their late echoes are stale.
  const sentValues = new Set<number>();
  // A different value received after the latest send, e.g. a rejected command or another surface.
  let fallback: number | undefined;
  // The latest received volume, restored when the latest send was not delivered.
  let lastReceived: number | undefined;
  let dropped = false;
  let sendSeq = 0;

  function paint() {
    slider.value = String(volume);
    slider.style.setProperty("--volume-progress", `${volume}%`);
    slider.setAttribute("aria-valuetext", `${volume}%`);
    mute.title = muted ? t("volumeControlUnmute") : t("playerKeyboardMute");
    mute.setAttribute("aria-label", mute.title);
    mute.setAttribute("aria-pressed", String(muted));
    const iconState = muted || volume === 0 ? "muted" : "audible";
    if (mute.dataset.state !== iconState) {
      mute.replaceChildren(createIcon(iconState === "muted" ? VolumeX : Volume2));
      mute.dataset.state = iconState;
    }
  }
  function flush() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (pending === undefined) return;
    const value = pending;
    pending = undefined;
    lastSent = Date.now();
    sentValues.add(value);
    fallback = undefined;
    const seq = ++sendSeq;
    dropped = false;
    const result = send("volume", value);
    if (result === false) dropped = true;
    else if (result instanceof Promise) result.then(ok => { if (ok === false) failed(seq); }, () => failed(seq));
  }
  function failed(seq: number) {
    if (seq !== sendSeq) return;
    dropped = true;
    // The reconciliation window already closed: restore the received state now.
    if (pending === undefined && localTimer === undefined && lastReceived !== undefined) {
      dropped = false;
      volume = lastReceived;
      paint();
    }
  }
  function change(value: number, throttle = false) {
    volume = Math.max(0, Math.min(100, value));
    if (localTimer !== undefined) clearTimeout(localTimer);
    localTimer = setTimeout(() => {
      localTimer = undefined;
      // Without a confirmation, only a value received after the latest send may replace the local one.
      const restore = dropped ? lastReceived : fallback;
      if (pending === undefined && restore !== undefined) {
        volume = restore;
        paint();
      }
      sentValues.clear();
      fallback = undefined;
      dropped = false;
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
    if (known) change(volume + (event.deltaY < 0 ? VOLUME_STEP : -VOLUME_STEP));
  }, { passive: false });
  slider.addEventListener("input", () => change(Number(slider.value), true));
  for (const type of ["change", "pointerup", "keyup", "blur"]) slider.addEventListener(type, flush);
  slider.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowDown", "ArrowRight", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (known) change(volume + (["ArrowLeft", "ArrowDown"].includes(event.key) ? -VOLUME_STEP : VOLUME_STEP));
  });
  // Keep the mini-player's pill and drag handles outside control gestures.
  for (const type of ["pointerdown", "click"]) element.addEventListener(type, event => event.stopPropagation());
  paint();
  return {
    element,
    flush,
    /** An undefined volume means no player state: keep the display, but do not step from it. */
    update(value?: number, isMuted?: boolean) {
      if (value === undefined) {
        known = false;
        return;
      }
      known = true;
      lastReceived = value;
      if (pending === undefined && (localTimer === undefined || value === volume)) {
        if (localTimer !== undefined) clearTimeout(localTimer);
        localTimer = undefined;
        sentValues.clear();
        fallback = undefined;
        dropped = false;
        volume = value;
      } else if (!sentValues.has(value)) fallback = value;
      if (isMuted !== undefined) muted = isMuted;
      paint();
    },
    destroy() {
      stopThumbMotion?.();
      flush();
      if (localTimer !== undefined) clearTimeout(localTimer);
      localTimer = undefined;
    },
  };
}
