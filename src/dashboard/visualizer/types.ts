export type VisualizerMode = "ball" | "spray" | "spectrum";
export interface RenderOptions {
  palette?: import("./palette").VisualizerPalette;
  mode: VisualizerMode;
  time: number;
  intensity: number;
  glitch: number;
  glitchSeed: number;
  particleBurst: number;
  light: {
    exposure: number;
    rim: number;
    particleBrightness: number;
    particleFraction: number;
    bloom: number;
  };
  scanlines: boolean;
  reducedMotion: boolean;
}
