// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { THEME_PRESETS } from "../src/shared/theme-colors";
import { readVisualizerPalette } from "../src/dashboard/visualizer/palette";

afterEach(() => document.body.replaceChildren());

it.each(THEME_PRESETS.filter(preset => preset.id !== "standard" && preset.id !== "neon"))(
  "reads all three $id brand colors in both appearances and updates the live palette",
  preset => {
    const root = document.createElement("div");
    root.dataset.theme = preset.id;
    const canvas = document.createElement("canvas");
    root.append(canvas);
    document.body.append(root);
    for (const appearance of ["light", "dark"] as const) {
      root.dataset.appearance = appearance;
      const swatch = preset.swatches[appearance];
      for (const [role, value] of Object.entries({ primary: swatch.primary, secondary: swatch.secondary, tertiary: swatch.accent, background: swatch.surface })) {
        canvas.style.setProperty(`--color-${role}`, value);
      }
      const palette = readVisualizerPalette(canvas);
      const normalized = (value: string) => [1, 3, 5].map(index => parseInt(value.slice(index, index + 2), 16) / 255);
      expect(palette.spectrum).toEqual([swatch.primary, swatch.secondary, swatch.accent]);
      expect(palette.ball).toEqual([swatch.primary, swatch.secondary, swatch.accent].map(normalized));
      expect(palette.bars).toEqual(palette.ball);
      expect(palette.particles).toEqual(palette.ball.slice(0, 2));
      expect(palette.canvas).toBe(swatch.surface);
      expect(palette.background).toEqual(normalized(swatch.surface));
    }
  },
);
