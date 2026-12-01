import { useLayoutEffect, useRef } from "preact/hooks";
import { isMotionEnabled } from "../shared/motion";

/** Keeps the selection decoration outside the tab's text and focus outline. */
export function SlidingSelection({ selected, selector, variant = "underline" }: {
  selected: string | undefined;
  selector: string;
  /** "pill" moves a filled background behind the item instead of an underline. */
  variant?: "underline" | "pill";
}) {
  const indicator = useRef<HTMLSpanElement>(null);
  const position = useRef<(animate: boolean) => void>();
  useLayoutEffect(() => {
    const mark = indicator.current;
    const parent = mark?.parentElement;
    const view = parent?.ownerDocument.defaultView;
    if (!mark || !parent || !view) return;
    const motion = view.matchMedia?.("(prefers-reduced-motion: reduce)");
    let animation: Animation | undefined;
    const place = (animate: boolean) => {
      const target = parent.querySelector<HTMLElement>(selector);
      if (!target) { mark.style.opacity = "0"; return; }
      const bounds = target.getBoundingClientRect();
      const container = parent.getBoundingClientRect();
      const x = bounds.left - container.left + parent.scrollLeft - parent.clientLeft;
      const pill = variant === "pill";
      const top = pill ? bounds.top : bounds.bottom - 3;
      const y = top - container.top + parent.scrollTop - parent.clientTop;
      const next = pill ? `translate(${x}px, ${y}px)` : `translate(${x}px, ${y}px) scaleX(${bounds.width})`;
      const width = pill ? `${bounds.width}px` : "";
      const height = pill ? `${bounds.height}px` : "";
      if (next === mark.style.transform && width === mark.style.width && height === mark.style.height &&
          mark.style.opacity === "1") return;
      const computed = view.getComputedStyle(mark);
      const previous: Keyframe = pill
        ? { transform: computed.transform, width: computed.width, height: computed.height }
        : { transform: computed.transform };
      const wasHidden = mark.style.opacity !== "1";
      animation?.cancel();
      mark.style.transform = next;
      mark.style.width = width;
      mark.style.height = height;
      mark.style.opacity = "1";
      parent.dataset.motionSelection = "";
      if (animate && !wasHidden && isMotionEnabled(view) && typeof mark.animate === "function") {
        const nextAnimation = mark.animate([previous, pill ? { transform: next, width, height } : { transform: next }], {
          duration: 420,
          easing: "cubic-bezier(.22, 1.18, .36, 1)",
        });
        animation = nextAnimation;
        const finish = () => { if (animation === nextAnimation) animation = undefined; };
        void nextAnimation.finished?.then(finish, finish);
      }
    };
    position.current = place;
    place(false);
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => place(false));
    resize?.observe(parent);
    for (const tab of parent.querySelectorAll<HTMLElement>("button")) resize?.observe(tab);
    const changed = () => { animation?.cancel(); place(false); };
    motion?.addEventListener("change", changed);
    view.addEventListener("resize", changed);
    return () => {
      position.current = undefined;
      animation?.cancel();
      resize?.disconnect();
      motion?.removeEventListener("change", changed);
      view.removeEventListener("resize", changed);
    };
  }, [selector, variant]);
  useLayoutEffect(() => { position.current?.(true); }, [selected]);
  return <span ref={indicator} class={variant === "pill" ? "sliding-selection pill" : "sliding-selection"} aria-hidden="true" />;
}
