import { createBeatLockLighting, createBeatLockTargetFades } from "../brightness";
import { readVisualizerPalette } from "../palette";
import { LOCK_RADIUS, type BeatLockSnapshot, type BeatLockTarget } from "./engine";

interface DrawingOptions {
  now: number;
  reducedMotion: boolean;
  reduceFlashes: boolean;
  active: boolean;
}

function readColors(canvas: HTMLCanvasElement) {
  const palette = readVisualizerPalette(canvas);
  const style = getComputedStyle(canvas);
  const ink = style.getPropertyValue("--visualizer-text").trim() || "CanvasText";
  const muted = style.getPropertyValue("--visualizer-muted").trim() || ink;
  const [low, mid, high] = palette.spectrum;
  return { base: palette.canvas, ink, bands: low === mid && mid === high ? [muted, low, ink] : [low, mid, high] };
}

function traceTarget(ctx: CanvasRenderingContext2D, band: number, x: number, y: number, radius: number) {
  if (band === 0) {
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    return;
  }
  const sides = band === 1 ? 4 : 6;
  for (let i = 0; i < sides; i++) {
    const angle = i * Math.PI * 2 / sides - Math.PI / 2;
    const px = x + Math.cos(angle) * radius;
    const py = y + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

export function createBeatLockDrawing(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  const light = createBeatLockLighting();
  const fadeTargets = createBeatLockTargetFades<BeatLockTarget>();
  let colors: ReturnType<typeof readColors> | undefined;
  let lastHitTime = -Infinity;
  let volley: BeatLockSnapshot["hits"] = [];

  return {
    invalidatePalette() { colors = undefined; },
    render(state: BeatLockSnapshot, options: DrawingOptions) {
      if (!ctx) return;
      colors ??= readColors(canvas);
      const { base, ink, bands } = colors;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const scale = Math.min(2, globalThis.devicePixelRatio || 1);
      const pixelWidth = Math.round(width * scale);
      const pixelHeight = Math.round(height * scale);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const size = Math.min(width, height);
      const centerX = width / 2;
      const centerY = height / 2;
      const radius = Math.max(7, Math.min(14, size * 0.035));
      const latestHitTime = Math.max(-Infinity, ...state.hits.map(hit => hit.time));
      const fresh = latestHitTime > lastHitTime;
      if (fresh) lastHitTime = latestHitTime;
      // A full bounding square includes fill, stroke, and the optional lock ring.
      const targetArea = Math.min(1, 4 * (radius + 7) ** 2 / (width * height));
      const { accepted, opacity } = light(options.now, fresh && state.time - latestHitTime < 100, {
        ...options, active: options.active && !!state.hits.length,
        area: Math.min(1, Math.max(volley.length, state.hits.length) * 4 * Math.PI * (radius + 6) / (width * height)),
      });
      if (accepted) volley = state.hits.filter(hit => hit.time === latestHitTime);
      if (!state.hits.length && !opacity) volley = [];
      const visibleTargets = fadeTargets(options.now, state.targets, targetArea, options);
      ctx.lineJoin = "round";
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.32;
      ctx.beginPath();
      ctx.arc(centerX, centerY, size * 0.085, 0, Math.PI * 2);
      ctx.stroke();

      for (const { target, opacity: targetOpacity } of visibleTargets) {
        if (!targetOpacity) continue;
        const x = target.x * width;
        const y = target.y * height;
        ctx.beginPath();
        traceTarget(ctx, target.band, x, y, radius);
        ctx.fillStyle = base;
        ctx.globalAlpha = 0.72 * targetOpacity;
        ctx.fill();
        ctx.strokeStyle = bands[target.band];
        ctx.globalAlpha = 0.94 * targetOpacity;
        ctx.lineWidth = 2;
        ctx.stroke();
        if (target.locked || target.queued) {
          ctx.beginPath();
          ctx.setLineDash(target.queued ? [] : [3, 3]);
          ctx.arc(x, y, radius + 5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      ctx.beginPath();
      ctx.strokeStyle = ink;
      ctx.globalAlpha = 0.72;
      ctx.lineWidth = 1.5;
      if (!state.holding) ctx.setLineDash([4, 5]);
      ctx.ellipse(state.aim.x * width, state.aim.y * height, width * LOCK_RADIUS, height * LOCK_RADIUS, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      if (opacity && volley.length) {
        ctx.beginPath();
        for (const hit of volley) {
          const x = hit.x * width;
          const y = hit.y * height;
          ctx.moveTo(x + radius + 5, y);
          ctx.arc(x, y, radius + 5, 0, Math.PI * 2);
        }
        ctx.strokeStyle = ink;
        ctx.globalAlpha = opacity;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    },
    dispose() { ctx?.clearRect(0, 0, canvas.width, canvas.height); },
  };
}
