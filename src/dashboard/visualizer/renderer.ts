import { drawSpectrum } from "./canvas";
import { webglScene } from "./webgl";
import type { RenderOptions } from "./types";
import { readVisualizerPalette } from "./palette";
export type { RenderOptions, VisualizerMode } from "./types";

export function createVisualizerRenderer(canvas: HTMLCanvasElement) {
  let gl: WebGL2RenderingContext | null = null;
  let scene: ReturnType<typeof webglScene> | undefined;
  let context: CanvasRenderingContext2D | null = null;
  let fallback: HTMLCanvasElement | undefined;
  let lost = false, disposed = false, scale = 1, average = 16, samples = 0;
  let previousStart = 0, frameAverage = 16;
  const initialDisplay = canvas.style.display;
  const makeFallback = () => {
    // An established WebGL canvas cannot provide a 2D context. Keep its identity for restoration.
    if (gl) {
      fallback = document.createElement("canvas");
      fallback.className = canvas.className; fallback.style.cssText = canvas.style.cssText;
      fallback.dataset.renderer = "canvas2d";
      fallback.setAttribute("aria-hidden", "true");
      canvas.insertAdjacentElement("afterend", fallback); canvas.style.display = "none";
      context = fallback.getContext("2d");
    } else context = canvas.getContext("2d");
  };
  const initialize = () => {
    try { scene = gl ? webglScene(gl) : undefined; }
    catch { scene = undefined; }
    if (scene && fallback) {
      fallback.remove(); fallback = undefined; context = null; canvas.style.display = initialDisplay;
    }
    if (!scene && !context) makeFallback();
  };
  try { gl = canvas.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "low-power" }); }
  catch { gl = null; }
  initialize();
  const onLost = (event: Event) => { event.preventDefault(); lost = true; scene = undefined; };
  const onRestored = () => {
    if (disposed || !lost) return;
    lost = false; initialize();
  };
  canvas.addEventListener("webglcontextlost", onLost); canvas.addEventListener("webglcontextrestored", onRestored);
  return {
    get kind(): "webgl2" | "canvas2d" { return scene ? "webgl2" : "canvas2d"; },
    render(frame: readonly number[], options: RenderOptions) {
      if (disposed || lost) return;
      options = { ...options, palette: readVisualizerPalette(canvas) };
      const start = performance.now();
      const frameTime = start - previousStart;
      if (!options.reducedMotion && previousStart && frameTime < 200) frameAverage = frameAverage * .92 + frameTime * .08;
      previousStart = start;
      const surface = fallback || canvas;
      const ratio = Math.min(2, globalThis.devicePixelRatio || 1) * scale;
      const width = Math.max(1, Math.round((surface.clientWidth || 640) * ratio));
      const height = Math.max(1, Math.round((surface.clientHeight || 360) * ratio));
      if (surface.width !== width || surface.height !== height) { surface.width = width; surface.height = height; }
      try {
        if (scene) scene.render(frame, options); else if (context) drawSpectrum(context, frame, options);
      } catch {
        scene?.dispose(); scene = undefined;
        if (!context) makeFallback();
        if (context) drawSpectrum(context, frame, options);
      }
      average = average * .92 + (performance.now() - start) * .08;
      if (++samples % 60 === 0) {
        if (average > 23 || frameAverage > 44) scale = Math.max(.5, scale * .8);
        else if (average < 12 && frameAverage < 25) scale = Math.min(1, scale + .05);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true; scene?.dispose(); scene = undefined;
      canvas.removeEventListener("webglcontextlost", onLost); canvas.removeEventListener("webglcontextrestored", onRestored);
      fallback?.remove(); context = null; canvas.style.display = initialDisplay;
    },
  };
}
