import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { generateTheme, THEME_PRESETS } from "../src/shared/theme-colors.ts";

const css = readFileSync(new URL("../src/shared/ui.css", import.meta.url), "utf8");
const parse = block => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]));
const blocks = selector => [...css.matchAll(new RegExp(selector.replace(/[.*+?^$()|[\]\\]/g, "\\$&") + " \{([^}]+)\}", "g"))].map(([, block]) => parse(block));
const [common, standardLight] = blocks(":root, :host");
const [standardDark] = blocks(':root[data-appearance="dark"], :host([data-appearance="dark"])');
const [neonLight] = blocks(':root[data-theme="neon"], :host([data-theme="neon"])');
const [neonDark] = blocks(':root[data-theme="neon"][data-appearance="dark"], :host([data-theme="neon"][data-appearance="dark"])');
const extremes = ["#ffff00", "#00ffff", "#ffffff", "#000000", "#ff0000", "#00ff00", "#0000ff", "#ff00ff", "#010101", "#fefefe", "#808080", "#ff8000", "#8000ff", "#008080", "#804020", "#ffb6c1", "#001133", "#33ff99", "#999900", "#ff0066"];
const generated = (seed, scheme) => Object.fromEntries(Object.entries(generateTheme(seed, scheme).tokens).map(([key, value]) => [key.slice(2), value]));
const schemes = [
  ["標準 ライト", { ...common, ...standardLight }],
  ["標準 ダーク", { ...common, ...standardDark }],
  ["ネオン ライト", { ...common, ...neonLight }],
  ["ネオン ダーク", { ...common, ...neonLight, ...neonDark }],
  ...extremes.flatMap((accent, index) => ["light", "dark"].map(scheme => [
    `カスタム ${accent} ${scheme}`, { ...common, ...generated({ accent, surface: extremes[(index + 7) % extremes.length] }, scheme) },
  ])),
];

function rgb(theme, name) {
  const value = theme[name];
  const reference = value?.match(/^var\(--([\w-]+)\)$/);
  if (reference) return rgb(theme, reference[1]);
  expect(value, name).toMatch(/^#[\da-f]{6}$/);
  return value.slice(1).match(/.{2}/g).map(channel => Number.parseInt(channel, 16));
}

function luminance(rgb) {
  const [red, green, blue] = rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function composite(front, back, opacity) {
  return front.map((channel, i) => channel * opacity + back[i] * (1 - opacity));
}

function contrast(foreground, background) {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const surfaces = ["background", "surface", "surface-variant", "surface-container-lowest", "surface-container-low",
  "surface-container", "surface-container-high", "surface-container-highest"];
const body = ["on-surface", "on-surface-variant", "action", "error-action", "success", "warning"];
const containerPairs = [
  ["on-primary", "primary"], ["on-primary-container", "primary-container"],
  ["on-secondary-container", "secondary-container"], ["on-tertiary-container", "tertiary-container"],
  ["on-accent", "accent"], ["on-sub", "sub"], ["on-error", "error"],
  ["on-error-container", "error-container"], ["inverse-on-surface", "inverse-surface"],
];
const interactionOpacities = theme => ["hover", "focus", "pressed"].map(state => Number.parseFloat(theme[`state-${state}`]) / 100);

it.each(schemes)("%sの本文・補足・ボタンのコントラストが 4.5:1 以上", (_, theme) => {
  const color = name => rgb(theme, `color-${name}`);
  for (const [foreground, background] of [...containerPairs, ...body.flatMap(f => surfaces.map(s => [f, s]))]) {
    const ink = color(foreground);
    const surface = color(background);
    expect(contrast(ink, surface), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
  }

  const interactivePairs = [
    ...containerPairs,
    ...["on-surface", "action", "error-action"].flatMap(f => surfaces.map(s => [f, s])),
  ];
  for (const [foreground, background] of interactivePairs) {
    const ink = color(foreground);
    const stateInk = color(background === "primary" ? "primary-state" : foreground);
    for (const opacity of interactionOpacities(theme)) {
      expect(contrast(ink, composite(stateInk, color(background), opacity)), `${foreground} on ${background} at ${opacity}`).toBeGreaterThanOrEqual(4.5);
    }
  }

  const row = color("surface-container-low");
  const rowInk = color("on-surface");
  const drag = Number.parseFloat(theme["state-dragged"]) / 100;
  for (const foreground of ["on-surface", "on-surface-variant", "action", "error-action"]) {
    expect(contrast(color(foreground), composite(rowInk, row, drag)), `${foreground} on a dragged row`).toBeGreaterThanOrEqual(4.5);
  }
  const disabled = Number.parseFloat(theme["state-disabled-container"]) / 100;
  for (const surface of surfaces) {
    const container = composite(rowInk, color(surface), disabled);
    expect(contrast(color("on-disabled"), container), `disabled label on ${surface}`).toBeGreaterThanOrEqual(4.5);
  }
});

// Every filtered backdrop channel is bounded by 0 and 255. Test all channel extrema,
// including a fully white backdrop, a fully black one, and fully saturated colors.
const backingColors = [0, 255].flatMap(r => [0, 255].flatMap(g => [0, 255].map(b => [r, g, b])));

it.each(schemes)("%sの Liquid Glass は背後の色と操作状態を含めて 4.5:1 以上", (_, theme) => {
  const surface = rgb(theme, "color-surface-container-high");
  const opacity = Number.parseFloat(theme["glass-opacity"]) / 100;
  const disabled = Number.parseFloat(theme["state-disabled-container"]) / 100;
  const inks = ["glass-on-surface", "glass-on-surface-variant", "glass-on-action", "glass-on-error"];
  for (const backing of backingColors) {
    const glass = composite(surface, backing, opacity);
    const disabledContainer = composite(rgb(theme, "color-on-surface"), glass, disabled);
    expect(contrast(rgb(theme, "glass-outline"), glass), "outline on glass").toBeGreaterThanOrEqual(3);
    expect(contrast(rgb(theme, "glass-on-surface-variant"), disabledContainer), `disabled label on glass over rgb(${backing})`).toBeGreaterThanOrEqual(4.5);
    for (const name of inks) {
      const ink = rgb(theme, name);
      for (const state of [0, ...interactionOpacities(theme)]) {
        expect(contrast(ink, composite(ink, glass, state)), `${name} on rgb(${backing}), state ${state}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});

it.each(schemes)("%sの環境光は最も明るい・暗い画像とスクリムを重ねても 4.5:1 以上", (_, theme) => {
  const surface = rgb(theme, "color-surface-container-high");
  const opacity = name => Number.parseFloat(theme[name]) / 100;
  const inks = ["glass-on-surface", "glass-on-surface-variant", "glass-on-action", "glass-on-error"];
  for (const backing of backingColors) {
    const glass = composite(surface, backing, opacity("glass-opacity"));
    for (const image of backingColors) {
      // Both crossfading images are composited inside one opacity group.
      const light = composite(image, glass, opacity("artwork-light-opacity"));
      const scrim = composite(surface, light, opacity("artwork-scrim-opacity"));
      const disabled = composite(rgb(theme, "color-on-surface"), scrim, opacity("state-disabled-container"));
      expect(contrast(rgb(theme, "glass-on-surface-variant"), disabled), `disabled label, backdrop ${backing}, cover ${image}`).toBeGreaterThanOrEqual(4.5);
      for (const name of inks) {
        const ink = rgb(theme, name);
        for (const state of [0, ...interactionOpacities(theme)]) {
          expect(contrast(ink, composite(ink, scrim, state)), `${name}, backdrop ${backing}, cover ${image}, state ${state}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  }
});

// Text roles cover the brand fills on every solid surface.
it.each(schemes)("%sのブランド文字は 4.5:1・細線は 3:1 以上", (_, theme) => {
  for (const surface of surfaces) {
    const background = rgb(theme, "color-" + surface);
    for (const role of ["primary-text", "accent-text", "sub-text"]) {
      expect(contrast(rgb(theme, "color-" + role), background), role + " on " + surface).toBeGreaterThanOrEqual(4.5);
    }
    for (const role of ["outline", "outline-variant", "focus"]) {
      expect(contrast(rgb(theme, "color-" + role), background), role + " on " + surface).toBeGreaterThanOrEqual(3);
    }
  }
});

it("keeps the mini-player progress fill distinguishable from its rail (3:1 for non-text)", () => {
  for (const [name, theme] of schemes) {
    expect(contrast(rgb(theme, "glass-on-action"), rgb(theme, "glass-progress-rail")), name).toBeGreaterThanOrEqual(3);
  }
});

it("keeps Standard first-paint CSS equal to the generated preset in both appearances", () => {
  for (const [scheme, actual] of [["light", standardLight], ["dark", standardDark]]) {
    const expected = generated(THEME_PRESETS[0].seed, scheme);
    for (const [key, value] of Object.entries(expected)) expect(actual[key], scheme + " " + key).toBe(value);
  }
});

it("keeps the original Neon palette and ambience", () => {
  expect(neonLight["color-primary"]).toBe("#d91b9b");
  expect(neonLight["color-background"]).toBe("#fff7fc");
  expect(neonDark["color-primary"]).toBe("#ff33cc");
  expect(neonDark["color-background"]).toBe("#120624");
  expect(neonLight["artwork-light-opacity"]).toBe("46%");
  expect(neonLight["glass-opacity"]).toBe("80%");
});

it("adjusts extreme custom accents and falls back safely for invalid CSS values", () => {
  for (const scheme of ["light", "dark"]) {
    const invalid = generateTheme({ accent: "red;--color-background:url(https://invalid)", surface: "#fff" }, scheme);
    expect(invalid.adjusted).toBe(true);
    expect(invalid.tokens).toEqual(generateTheme(THEME_PRESETS[0].seed, scheme).tokens);
    expect(generateTheme({ accent: scheme === "light" ? "#ffffff" : "#000000", surface: "#808080" }, scheme).adjusted).toBe(true);
  }
});
