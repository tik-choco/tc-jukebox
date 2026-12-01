/**
 * Spring and rubber-band math adapted from UI Moments, gallery/originals/interaction.mjs
 * commit a82d4693aa965034e676f0abf3bd4fcbdac8243c.
 * Copyright (c) 2026 guanmo-ai. MIT License (docs/licenses/UI-Moments-MIT.txt).
 */

const reducedMotion = "(prefers-reduced-motion: reduce)";
const forcedColors = "(forced-colors: active)";
const reducedTransparency = "(prefers-reduced-transparency: reduce)";
const returnEase = "cubic-bezier(.2,.9,.34,1.16)";
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function isMotionEnabled(view: Window | null | undefined = globalThis.window): boolean {
  return !view?.matchMedia?.(reducedMotion).matches;
}

export function rubberBand(value: number, min: number, max: number, limit = 28): number {
  const edge = clamp(value, min, max);
  const excess = (value - edge) * .35;
  return limit > 0 ? edge + excess / (1 + Math.abs(excess) / limit) : edge;
}

/** Retarget from the most recently painted position. Velocity is in units per second. */
export function springValue(
  initial: number[],
  paint: (value: number[]) => void,
  { element, view = element?.ownerDocument.defaultView ?? globalThis.window }: { element?: Element; view?: Window } = {},
) {
  const preference = view?.matchMedia?.(reducedMotion);
  let value = initial;
  let frame: number | undefined;
  let target: number[] | undefined;

  function stop() {
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    frame = undefined;
    target = undefined;
    preference?.removeEventListener?.("change", preferenceChanged);
  }

  function set(next: number[]) {
    stop();
    value = next;
    paint(value);
  }

  function settle() {
    if (target) set(target);
  }

  function preferenceChanged(event: MediaQueryListEvent) {
    if (event.matches) settle();
  }

  function to(next: number[], velocity: number[] = []) {
    stop();
    if (element && !element.isConnected) return;
    if (!view?.requestAnimationFrame || preference?.matches ||
        next.every((end, i) => end === value[i] && !velocity[i])) {
      set(next);
      return;
    }
    target = next;
    const from = value;
    const start = view.performance.now();
    preference?.addEventListener?.("change", preferenceChanged);

    function tick(now: number) {
      if (element && !element.isConnected) {
        stop();
        return;
      }
      const time = Math.max(0, now - start) / 1000;
      if (preference?.matches || time >= .48) {
        settle();
        return;
      }
      const decay = Math.exp(-15 * time);
      const cos = Math.cos(13 * time);
      const sin = Math.sin(13 * time);
      value = next.map((end, i) => {
        const distance = from[i] - end;
        const speed = clamp(velocity[i] ?? 0, -1100, 1100);
        return end + decay * (distance * cos + (speed + 15 * distance) / 13 * sin);
      });
      paint(value);
      if (target === next) frame = view.requestAnimationFrame(tick);
    }
    frame = view.requestAnimationFrame(tick);
  }

  return { get value() { return value; }, set, to, stop, settle, destroy: stop };
}

/** Observe native slider gestures without touching capture, keyboard, wheel, or values. */
export function bindSliderMotion(
  slider: HTMLElement,
  { vertical = false, inset = 0 }: { vertical?: boolean; inset?: number } = {},
): () => void {
  const ownerView = slider.ownerDocument.defaultView;
  if (!ownerView) return () => {};
  const view = ownerView;
  const preference = view.matchMedia?.(reducedMotion);
  const resting = [0, 0];
  const spring = springValue(resting, ([offset, growth]) => {
    if (offset) slider.style.setProperty("--motion-thumb-offset", offset + "px");
    else slider.style.removeProperty("--motion-thumb-offset");
    if (growth) slider.style.setProperty("--motion-thumb-scale", String(1 + growth));
    else slider.style.removeProperty("--motion-thumb-scale");
  }, { element: slider, view });
  let gesture: AbortController | undefined;

  function down(event: PointerEvent) {
    if (gesture || !event.isPrimary || event.button !== 0 || slider.matches(":disabled,[aria-disabled=true]") ||
        preference?.matches) return;
    const pointerId = event.pointerId;
    gesture = new AbortController();
    const options = { capture: true, passive: true, signal: gesture.signal };
    move(event);

    function move(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return;
      if (!slider.isConnected || slider.matches(":disabled,[aria-disabled=true]")) {
        finish(true);
        return;
      }
      const rect = slider.getBoundingClientRect();
      const start = vertical ? rect.top : rect.left;
      const end = vertical ? rect.bottom : rect.right;
      const padding = Math.min(inset, (end - start) / 2);
      const point = vertical ? pointer.clientY : pointer.clientX;
      const edge = clamp(point, start + padding, end - padding);
      spring.set([rubberBand(point, start + padding, end - padding, 10) - edge, .28]);
    }

    function finish(immediate = false) {
      gesture?.abort();
      gesture = undefined;
      if (immediate) spring.set(resting);
      else spring.to(resting);
    }

    function end(pointer: PointerEvent) {
      if (pointer.pointerId === pointerId) finish();
    }

    view.addEventListener("pointermove", move, options);
    view.addEventListener("pointerup", end, options);
    view.addEventListener("pointercancel", end, options);
    slider.addEventListener("lostpointercapture", end, options);
    view.addEventListener("blur", () => finish(true), options);
    view.addEventListener("pagehide", () => finish(true), options);
    preference?.addEventListener?.("change", change, options);
    function change(event: MediaQueryListEvent) {
      if (event.matches) finish(true);
    }
  }

  slider.addEventListener("pointerdown", down, { passive: true });
  return () => {
    slider.removeEventListener("pointerdown", down);
    gesture?.abort();
    gesture = undefined;
    spring.set(resting);
  };
}

function animate(
  element: Element, keyframes: Keyframe[], duration: number, effectsOnly = false,
): Animation | undefined {
  const view = element.ownerDocument.defaultView;
  if (!element.isConnected || typeof element.animate !== "function") return;
  const preferences = [view?.matchMedia?.(reducedMotion)];
  if (effectsOnly) preferences.push(view?.matchMedia?.(forcedColors), view?.matchMedia?.(reducedTransparency));
  if (preferences.some(query => query?.matches)) return;
  // Fades must also end at full opacity when reduced transparency turns on mid-animation.
  const fades = keyframes.some(frame => frame.opacity !== undefined && Number(frame.opacity) < 1);
  const watched = fades && !effectsOnly ? [...preferences, view?.matchMedia?.(reducedTransparency)] : preferences;
  const animation = element.animate(keyframes, { duration, easing: returnEase });
  function cancel(event: MediaQueryListEvent) {
    if (event.matches) animation.cancel();
  }
  for (const query of watched) query?.addEventListener?.("change", cancel);
  const cleanup = () => { for (const query of watched) query?.removeEventListener?.("change", cancel); };
  void animation.finished.then(cleanup, cleanup);
  return animation;
}

const iconTransitions = new WeakMap<Element, () => void>();

export function animateIcon(icon: Element, outgoing?: Element): void {
  const parent = icon.parentElement;
  if (!parent) return;
  iconTransitions.get(parent)?.();
  const opaque = icon.ownerDocument.defaultView?.matchMedia?.(reducedTransparency).matches;
  const incoming = animate(icon, [
    { transform: "scale(.72)", opacity: opaque ? 1 : .55 },
    { transform: "scale(1)", opacity: 1 },
  ], 245);
  if (!incoming) return;

  let exit: Animation | undefined;
  if (outgoing && !opaque) {
    outgoing.classList.add("motion-icon-old");
    outgoing.setAttribute("aria-hidden", "true");
    parent.append(outgoing);
    exit = animate(outgoing, [
      { transform: "scale(1)", opacity: 1 },
      { transform: "scale(.6)", opacity: 0 },
    ], 145);
    const remove = () => outgoing.remove();
    if (exit) void exit.finished.then(remove, remove);
    else remove();
  }
  function interrupt() {
    incoming?.cancel();
    exit?.cancel();
    outgoing?.remove();
  }
  iconTransitions.set(parent, interrupt);
  const finish = () => {
    if (iconTransitions.get(parent) === interrupt) iconTransitions.delete(parent);
  };
  void incoming.finished.then(finish, finish);
}

const likePulses = new WeakMap<Element, Animation>();
const likeEffects = new WeakMap<HTMLElement, () => void>();

export function animateLike(button: HTMLElement, liked: boolean): void {
  likeEffects.get(button)?.();
  const icon = button.querySelector("svg");
  if (icon) {
    likePulses.get(icon)?.cancel();
    const pulse = animate(icon, liked
      ? [{ transform: "scale(.88)" }, { transform: "scale(1.16)", offset: .4 }, { transform: "scale(1)" }]
      : [{ transform: "scale(.87)" }, { transform: "scale(1)" }], liked ? 330 : 185);
    if (pulse) likePulses.set(icon, pulse);
  }
  const view = button.ownerDocument.defaultView;
  if (!liked || !button.isConnected || typeof button.animate !== "function" || !isMotionEnabled(view) ||
      view?.matchMedia?.(forcedColors).matches || view?.matchMedia?.(reducedTransparency).matches) return;

  const layer = button.ownerDocument.createElement("span");
  layer.className = "motion-like-effect";
  layer.setAttribute("aria-hidden", "true");
  button.append(layer);
  const animations: Animation[] = [];
  function part(className: string, keyframes: Keyframe[], duration: number) {
    const node = button.ownerDocument.createElement("span");
    node.className = className;
    layer.append(node);
    const animation = animate(node, keyframes, duration, true);
    if (animation) animations.push(animation);
    else node.remove();
  }
  part("motion-like-ring", [
    { transform: "translate(-50%, -50%) scale(.55)", opacity: .75 },
    { transform: "translate(-50%, -50%) scale(1.5)", opacity: 0 },
  ], 480);
  for (let i = 0; i < 7; i++) {
    const angle = i * Math.PI * 2 / 7 - Math.PI / 2;
    const radius = i % 2 ? 21 : 26;
    part("motion-like-particle", [
      { transform: "translate(-50%, -50%) scale(.65)", opacity: 1 },
      { transform: "translate(" + (Math.cos(angle) * radius).toFixed(2) + "px, " + (Math.sin(angle) * radius).toFixed(2) + "px) scale(.45)", opacity: 0 },
    ], 460 + (i % 3) * 30);
  }
  function cleanup() {
    for (const animation of animations) animation.cancel();
    layer.remove();
    if (likeEffects.get(button) === cleanup) likeEffects.delete(button);
  }
  likeEffects.set(button, cleanup);
  if (animations.length) void Promise.all(animations.map(animation => animation.finished)).then(cleanup, cleanup);
  else cleanup();
}

const counts = new WeakMap<HTMLElement, { value: number; text: string; animations: Animation[] }>();

/** Rotating digits are decorative. The formatted value is accessible immediately. */
export function setOdometer(element: HTMLElement, value: number, format: (value: number) => string = String): void {
  const previous = counts.get(element);
  const text = format(value);
  if (previous?.text === text && element.firstElementChild?.classList.contains("motion-count-display")) return;
  for (const animation of previous?.animations ?? []) animation.cancel();

  const doc = element.ownerDocument;
  const display = doc.createElement("span");
  display.className = "motion-count-display";
  display.setAttribute("aria-hidden", "true");
  const label = doc.createElement("span");
  label.className = "motion-count-value";
  label.textContent = text;
  element.classList.add("motion-count");
  element.replaceChildren(display, label);
  const animations: Animation[] = [];
  counts.set(element, { value, text, animations });

  const oldDigits = previous?.text.match(/\d/g) ?? [];
  const parts = text.match(/\d|\D+/g) ?? [];
  let position = (text.match(/\d/g) ?? []).length;
  const direction = value > (previous?.value ?? value) ? 1 : -1;
  const shouldAnimate = !!previous && isMotionEnabled(doc.defaultView);
  for (const part of parts) {
    const current = doc.createElement("span");
    current.dataset.motionText = part;
    if (!/^\d$/.test(part)) {
      display.append(current);
      continue;
    }
    const digit = doc.createElement("span");
    digit.className = "motion-count-digit";
    digit.append(current);
    display.append(digit);
    const old = oldDigits.at(-position--);
    if (!shouldAnimate || old === part) continue;

    const incoming = animate(current, [
      { transform: "translateY(" + direction * 100 + "%)" }, { transform: "translateY(0)" },
    ], 320);
    if (!incoming) continue;
    animations.push(incoming);
    if (old !== undefined) {
      const outgoing = doc.createElement("span");
      outgoing.className = "motion-count-old";
      outgoing.dataset.motionText = old;
      digit.append(outgoing);
      const animation = animate(outgoing, [
        { transform: "translateY(0)" }, { transform: "translateY(" + -direction * 100 + "%)" },
      ], 320);
      if (animation) {
        animations.push(animation);
        void animation.finished.then(() => outgoing.remove(), () => outgoing.remove());
      } else outgoing.remove();
    }
  }
}
