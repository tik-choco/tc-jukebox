export type VisualizerMode = "ball" | "spray" | "spectrum";
export interface RenderOptions {
  mode: VisualizerMode;
  time: number;
  intensity: number;
  glitch: number;
  scanlines: boolean;
  reducedMotion: boolean;
}
