export type RGB = readonly [number, number, number];
export interface VisualizerPalette {
  canvas: string;
  spectrum: readonly [string, string, string];
  ball: readonly [RGB, RGB, RGB];
  bars: readonly [RGB, RGB, RGB];
  particles: readonly [RGB, RGB];
  background: RGB;
  backgroundGlow: RGB;
}

function rgb(value: string, fallback: RGB): RGB {
  const hex = /^#([\da-f]{6})$/i.exec(value.trim());
  if (hex) return [0, 2, 4].map(index => parseInt(hex[1].slice(index, index + 2), 16) / 255) as unknown as RGB;
  const channels = value.trim().split(/\s+/).map(Number);
  return channels.length === 3 && channels.every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 1)
    ? channels as unknown as RGB : fallback;
}

// The CSS palette inherits the theme's semantic colors. Shader-only colors are
// numeric tokens so the Neon preset retains its original floating-point values.
export function readVisualizerPalette(element: HTMLCanvasElement): VisualizerPalette {
  const style = getComputedStyle(element);
  const get = (name: string) => style.getPropertyValue(`--visualizer-${name}`).trim();
  const primary = rgb(get("primary"), [.35, .43, .52]);
  const color = (name: string) => rgb(get(name), primary);
  return {
    canvas: get("canvas") || get("background") || "Canvas",
    spectrum: [get("spectrum-a") || "CanvasText", get("spectrum-b") || "CanvasText", get("spectrum-c") || "CanvasText"],
    ball: [color("ball-a"), color("ball-b"), color("ball-c")],
    bars: [color("bars-a"), color("bars-b"), color("bars-c")],
    particles: [color("particles-a"), color("particles-b")],
    background: rgb(get("shader-background"), [.04, .04, .04]),
    backgroundGlow: rgb(get("shader-glow"), [0, 0, 0]),
  };
}
