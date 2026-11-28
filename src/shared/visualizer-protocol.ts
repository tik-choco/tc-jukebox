/** Quantized, ephemeral analysis. Waveform samples use 128 as their zero point. */
export type VisualizerFrame = number[];
export const VISUALIZER_FRAME_LENGTH = 164;
export const VISUALIZER_BANDS = 32;
export const VISUALIZER_WAVEFORM = 128;

export function isVisualizerFrame(value: unknown): value is VisualizerFrame {
  return Array.isArray(value) && value.length === VISUALIZER_FRAME_LENGTH &&
    Array.from(value).every(sample => Number.isInteger(sample) && sample >= 0 && sample <= 255);
}

export type VisualizerMessage = { type: "visualizer-frame"; values: VisualizerFrame } |
  { type: "visualizer-unavailable" } | { type: "visualizer-control"; active: boolean };

export function isVisualizerMessage(value: unknown): value is VisualizerMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  const keys = Object.keys(message);
  if (message.type === "visualizer-frame") return keys.length === 2 && isVisualizerFrame(message.values);
  if (message.type === "visualizer-control") return keys.length === 2 && typeof message.active === "boolean";
  return message.type === "visualizer-unavailable" && keys.length === 1;
}
