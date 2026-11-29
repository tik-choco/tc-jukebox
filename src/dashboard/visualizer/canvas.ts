import type { RenderOptions } from "./types";
import { readVisualizerPalette } from "./palette";

export function drawSpectrum(context: CanvasRenderingContext2D, frame: readonly number[], options: RenderOptions) {
  const { width, height } = context.canvas;
  const intensity = options.intensity * (options.reducedMotion ? .22 : 1);
  const palette = options.palette ?? readVisualizerPalette(context.canvas);
  context.fillStyle = palette.canvas; context.fillRect(0, 0, width, height);
  context.globalAlpha = options.light.exposure;
  const gradient = context.createLinearGradient(0, 0, width, 0);
  gradient.addColorStop(0, palette.spectrum[0]); gradient.addColorStop(.55, palette.spectrum[1]); gradient.addColorStop(1, palette.spectrum[2]);
  context.fillStyle = gradient; context.strokeStyle = gradient;
  const step = width * .82 / 32;
  for (let i = 0; i < 32; i++) {
    const barHeight = height * (.012 + (frame[4 + i] || 0) / 255 * .32 * intensity);
    context.fillRect(width * .09 + i * step, height * .72 - barHeight / 2, step * .64, barHeight);
  }
  context.beginPath(); context.lineWidth = Math.max(1, width / 650);
  for (let i = 0; i <= 128; i++) {
    const angle = i / 128 * Math.PI * 2;
    const wave = ((frame[36 + (i % 128)] ?? 128) - 128) / 127;
    const radius = Math.min(width, height) * (.21 + wave * .032 * intensity);
    const x = width / 2 + Math.cos(angle) * radius, y = height * .36 + Math.sin(angle) * radius;
    if (i === 0) context.moveTo(x, y); else context.lineTo(x, y);
  }
  context.closePath(); context.stroke();
  const sweep = options.time * 0.55;
  const sample = Math.floor(((sweep / (Math.PI * 2)) % 1) * 128);
  const amplitude = ((frame[36 + sample] ?? 128) - 128) / 127;
  const radius = Math.min(width, height) * (.21 + amplitude * .032 * intensity);
  context.beginPath();
  context.arc(width / 2 + Math.cos(sweep) * radius, height * .36 + Math.sin(sweep) * radius, context.lineWidth, 0, Math.PI * 2);
  context.fill();
  context.globalAlpha = 1;
}
