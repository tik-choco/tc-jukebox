import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync(new URL("../src/shared/ui.css", import.meta.url), "utf8");
const [light, dark] = [...css.matchAll(/:root, :host \{([^}]+)\}/g)].map(([, block]) =>
  Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/g)].map(([, name, value]) => [name, value])),
);

function luminance(hex) {
  const [red, green, blue] = hex.slice(1).match(/.{2}/g).map(channel => {
    const value = parseInt(channel, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

const surfaces = ["background", "surface", "surface-raised", "surface-hover", "surface-active", "accent-soft"];
const pairs = [
  ...["text", "text-secondary", "accent-text", "danger", "success", "warning"].flatMap(foreground =>
    surfaces.map(background => [foreground, background])),
  ...["accent", "accent-hover", "accent-active"].map(background => ["on-accent", background]),
  ...["danger", "danger-hover", "danger-active"].map(background => ["on-danger", background]),
];

it.each([["ライト", light], ["ダーク", { ...light, ...dark }]])(
  "%sの本文・補足・ボタン・状態表示のコントラストが 4.5:1 以上",
  (_, theme) => {
    for (const [foreground, background] of pairs) {
      const a = luminance(theme[foreground]);
      const b = luminance(theme[background]);
      expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  },
);
