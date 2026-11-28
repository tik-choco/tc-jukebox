import { useEffect, useRef } from "preact/hooks";
import type { RefObject } from "preact";
import { createFlashLimiter } from "./policy";
import { createVisualizerRenderer, type VisualizerMode } from "./renderer";
import { VISUALIZER_BANDS, VISUALIZER_FRAME_LENGTH } from "../../shared/visualizer-protocol";

const silence: number[] = Array.from({ length: VISUALIZER_FRAME_LENGTH }, (_, index) => index < 4 + VISUALIZER_BANDS ? 0 : 128);
const allowFlash = createFlashLimiter();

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
    let raf = 0;
    let lastDraw = 0;
    let time = 0;
    let visualPosition = latest.current.position;
    let previousPosition = visualPosition;
    let lastFrame = silence;
    let hasAudio = false;
    let previousOnset = false;
    let glitchUntil = 0;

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
        lastFrame = liveFrame ?? silence;
        hasAudio = !!liveFrame;
      } else {
        glitchUntil = 0;
        previousOnset = false;
        if (previousPosition !== config.position) {
          visualPosition = previousPosition = config.position;
          if (!liveFrame) time = visualPosition * 0.15;
        }
      }
      lastDraw = config.active ? now : 0;
      const onset = config.active && !config.reducedMotion && !!liveFrame?.[3];
      const accent = onset && !previousOnset && allowFlash(now, config.reduceFlashes);
      previousOnset = onset;
      if (accent) glitchUntil = now + 135;
      const glitch = config.active && !config.reducedMotion && liveFrame
        ? config.glitch * (config.reduceFlashes ? 0.25 : 1) * Math.max(0, (glitchUntil - now) / 135)
        : 0;
      const frame = lastFrame[3] ? [...lastFrame] : lastFrame;
      if (lastFrame[3]) frame[3] = accent ? Math.round(lastFrame[3] * (config.reduceFlashes ? 0.22 : 1)) : 0;
      renderer.render(frame, {
        mode: config.mode, time, intensity: config.intensity, glitch,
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
        glitchUntil = 0;
        previousOnset = false;
      }
      schedule();
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(element);
    element.addEventListener("webglcontextrestored", schedule);
    schedule();
    return () => {
      redraw.current = undefined;
      cancelAnimationFrame(raf);
      resize.disconnect();
      element.removeEventListener("webglcontextrestored", schedule);
      renderer.dispose();
    };
  }, []);

  const { active, visible, mode, intensity, glitch, reduceFlashes, scanlines, reducedMotion, position } = options;
  useEffect(() => redraw.current?.(), [active, visible, mode, intensity, glitch, reduceFlashes, scanlines, reducedMotion, active ? 0 : position]);
}
