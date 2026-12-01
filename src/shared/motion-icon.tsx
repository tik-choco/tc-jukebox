import { Check, Copy, type IconNode } from "lucide";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { createIcon, Icon } from "./icons";
import { animateIcon, animateLike } from "./motion";

/** Keeps animation state outside playback and command handling. */
export function MotionIcon({ icon, filled, like = false, identity }: { icon: IconNode; filled?: boolean; like?: boolean; identity?: string }) {
  const host = useRef<HTMLSpanElement>(null);
  const previous = useRef<{ icon: IconNode; filled?: boolean; identity?: string }>();
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { icon, filled, identity };
    const element = host.current;
    if (!before || !element || before.identity !== identity) return;
    if (like && !!before.filled !== !!filled) {
      const button = element.closest("button");
      if (button) animateLike(button, !!filled);
    } else if (!like && before.icon !== icon) {
      const svg = element.querySelector("svg");
      if (svg) animateIcon(svg, createIcon(before.icon, { filled: before.filled }));
    }
  }, [icon, filled, identity, like]);
  return <span ref={host} class="motion-icon"><Icon icon={icon} filled={filled} /></span>;
}

export function useCopyFeedback() {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!revision) return;
    const timer = setTimeout(() => setRevision(0), 1600);
    return () => clearTimeout(timer);
  }, [revision]);
  return {
    icon: revision ? Check : Copy,
    show: () => setRevision(value => value + 1),
    reset: () => setRevision(0),
  };
}
