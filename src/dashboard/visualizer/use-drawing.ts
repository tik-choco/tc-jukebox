import { useEffect, useRef } from "preact/hooks";
import type { RefObject } from "preact";
import { createBrightnessControl } from "./brightness";
import { createVisualizerRenderer, type VisualizerMode } from "./renderer";

interface Drawing {
  active: boolean;
  visible: boolean;
  position: number;
  mode: VisualizerMode;
  intensity: number;
  glitch: number;
  reduceFlashes: boolean;
  scanlines: boolean;
  reducedMotion: boolean;
}

export function useVisualizerDrawing(canvas: RefObject<HTMLCanvasElement>, signal: RefObject<number[] | undefined>, options: Drawing) {
  const latest = useRef(options);
  latest.current = options;
  const redraw = useRef<() => void>();

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const renderer = createVisualizerRenderer(element);
    const brightness = createBrightnessControl();
    let raf = 0;
    let lastDraw = 0;
    let time = 0;
    let visualPosition = latest.current.position;
    let previousPosition = visualPosition;
    let hasAudio = false;

    const schedule = () => { if (!raf && latest.current.visible) raf = requestAnimationFrame(draw); };
    const draw = (now: number) => {
      raf = 0;
      const config = latest.current;
      if (!config.visible || document.hidden) return;
      const elapsed = lastDraw ? Math.min(0.12, (now - lastDraw) / 1000) : 0;
      const liveFrame = signal.current;
      if (config.active) {
        if (config.reducedMotion && lastDraw && now - lastDraw < 80) { schedule(); return; }
        if (previousPosition !== config.position && Math.abs(config.position - visualPosition) > 0.45) visualPosition = config.position;
        visualPosition += elapsed;
        previousPosition = config.position;
        time = liveFrame ? time + elapsed * (config.reducedMotion ? 0.14 : 1) : visualPosition * 0.15;
        hasAudio = !!liveFrame;
      } else {
        if (previousPosition !== config.position) {
          visualPosition = previousPosition = config.position;
          if (!liveFrame) time = visualPosition * 0.15;
        }
      }
      lastDraw = config.active ? now : 0;
      const { frame, ...lighting } = brightness.update(now, config.active ? elapsed : 0, config.active ? liveFrame ?? undefined : undefined, config);
      renderer.render(frame, {
        ...lighting, mode: config.mode, time, intensity: config.intensity,
        scanlines: config.scanlines, reducedMotion: config.reducedMotion || !hasAudio,
      });
      element.dataset.renderer = renderer.kind;
      if (config.active) schedule();
    };
    redraw.current = () => {
      if (!latest.current.active) {
        cancelAnimationFrame(raf);
        raf = 0;
        lastDraw = 0;
        brightness.stopPulse();
      }
      schedule();
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(element);
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-appearance", "style"] });
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", schedule);
    element.addEventListener("webglcontextrestored", schedule);
    schedule();
    return () => {
      redraw.current = undefined;
      cancelAnimationFrame(raf);
      resize.disconnect();
      theme.disconnect();
      scheme.removeEventListener("change", schedule);
      element.removeEventListener("webglcontextrestored", schedule);
      renderer.dispose();
    };
  }, []);

  const { active, visible, mode, intensity, glitch, reduceFlashes, scanlines, reducedMotion, position } = options;
  useEffect(() => redraw.current?.(), [active, visible, mode, intensity, glitch, reduceFlashes, scanlines, reducedMotion, active ? 0 : position]);
}
