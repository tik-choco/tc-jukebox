import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { generateTheme, THEME_PRESETS } from "../src/shared/theme-colors.ts";

const css = readFileSync(new URL("../src/shared/ui.css", import.meta.url), "utf8");
const parse = block => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]));
const blocks = selector => [...css.matchAll(new RegExp(selector.replace(/[.*+?^$()|[\]\\]/g, "\\$&") + " \{([^}]+)\}", "g"))].map(([, block]) => parse(block));
const [common, standardLight] = blocks(":root, :host");
const [standardLightStateColors] = blocks(':root[data-theme="standard"], :host([data-theme="standard"])');
const [standardDark] = blocks(':root[data-appearance="dark"], :host([data-appearance="dark"])');
const [standardSystemDark] = blocks(':root:not([data-appearance="light"]), :host(:not([data-appearance="light"]))');
const [neonLight] = blocks(':root[data-theme="neon"], :host([data-theme="neon"])');
const [neonDark] = blocks(':root[data-theme="neon"][data-appearance="dark"], :host([data-theme="neon"][data-appearance="dark"])');
const newPresets = [
  "miami-neon-86", "new-york-concrete", "los-angeles-92", "san-francisco-fog",
  "las-vegas-jackpot", "los-angeles-money", "miami-sunset", "mint-night", "peach-sky",
];
const presetSchemes = newPresets.flatMap(id => {
  const [light] = blocks(`:root[data-theme="${id}"], :host([data-theme="${id}"])`);
  const [dark] = blocks(`:root[data-theme="${id}"][data-appearance="dark"], :host([data-theme="${id}"][data-appearance="dark"])`);
  return [[`${id} light`, { ...common, ...light }], [`${id} dark`, { ...common, ...light, ...dark }]];
});
const extremes = ["#ffff00", "#00ffff", "#ffffff", "#000000", "#ff0000", "#00ff00", "#0000ff", "#ff00ff", "#010101", "#fefefe", "#808080", "#ff8000", "#8000ff", "#008080", "#804020", "#ffb6c1", "#001133", "#33ff99", "#999900", "#ff0066"];
const generated = (seed, scheme) => Object.fromEntries(Object.entries(generateTheme(seed, scheme).tokens).map(([key, value]) => [key.slice(2), value]));
const standardLightTheme = { ...common, ...standardLight, ...standardLightStateColors };
const standardDarkTheme = { ...common, ...standardDark };
const schemes = [
  ["標準 ライト", standardLightTheme],
  ["標準 ダーク", standardDarkTheme],
  ["ネオン ライト", { ...common, ...neonLight }],
  ["ネオン ダーク", { ...common, ...neonLight, ...neonDark }],
  ...presetSchemes,
  ...extremes.flatMap((accent, index) => ["light", "dark"].map(scheme => [
    `カスタム ${accent} ${scheme}`, { ...common, ...generated({ accent, surface: extremes[(index + 7) % extremes.length] }, scheme) },
  ])),
];

const mistaiTokens = blocks(":root, :host").at(-1);
it.each(schemes)("%sの mistai 設定・ポータル・状態表示は 4.5:1 以上", (_, theme) => {
  const mapped = { ...theme, ...mistaiTokens };
  for (const surface of ["mistai-surface", "mistai-surface-2"]) {
    for (const foreground of ["mistai-text", "mistai-text-strong", "mistai-text-muted", "mistai-danger-text", "mistai-warning", "mistai-success"]) {
      expect(contrast(rgb(mapped, foreground), rgb(mapped, surface)), `${foreground} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(rgb(mapped, "mistai-border"), rgb(mapped, surface)), `border on ${surface}`).toBeGreaterThanOrEqual(3);
    expect(contrast(rgb(mapped, "mistai-focus"), rgb(mapped, surface)), `focus on ${surface}`).toBeGreaterThanOrEqual(3);
  }
  expect(contrast(rgb(theme, "color-on-primary"), rgb(mapped, "mistai-primary"))).toBeGreaterThanOrEqual(4.5);
  expect(contrast(rgb(theme, "color-on-primary-container"), rgb(mapped, "mistai-primary-soft"))).toBeGreaterThanOrEqual(4.5);
});

it("ships mistai settings CSS without remote resources", () => {
  const mistaiCss = readFileSync(new URL("../node_modules/@tik-choco/mistai/dist/preact/ui.css", import.meta.url), "utf8");
  expect(mistaiCss).not.toMatch(/@import|url\s*\(/i);
});

function rgb(theme, name, fallback = name) {
  const value = theme[name] === "initial" ? theme[fallback] : theme[name] ?? theme[fallback];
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
const stateOpacity = (theme, state) => Number.parseFloat(theme[`state-${state}`]) / 100;
const interactionOpacities = theme => ["hover", "focus", "pressed"].map(state => stateOpacity(theme, state));

it.each(schemes)("%sの本文・補足・ボタンのコントラストを検査する", (_, theme) => {
  const color = name => rgb(theme, `color-${name}`);
  for (const [foreground, background] of [...containerPairs, ...body.flatMap(f => surfaces.map(s => [f, s]))]) {
    const ink = color(foreground);
    const surface = color(background);
    expect(contrast(ink, surface), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
  }

  const usesStaticAccentFills = theme === standardLightTheme || theme === standardDarkTheme
    || presetSchemes.some(([, value]) => value === theme);
  const interactivePairs = [
    // Accent/sub fills have static on-colors but no interactive button consumers.
    // Filled buttons use primary, tonal containers or error in the shared CSS.
    ...containerPairs.filter(([, background]) => !usesStaticAccentFills || (background !== "accent" && background !== "sub")),
    ...["on-surface", "action", "error-action"].flatMap(f => surfaces.map(s => [f, s])),
  ];
  for (const [foreground, background] of interactivePairs) {
    const ink = color(foreground);
    const stateInk = color(background === "primary" ? "primary-state" : foreground);
    for (const opacity of interactionOpacities(theme)) {
      expect(contrast(ink, composite(stateInk, color(background), opacity)), `${foreground} on ${background} at ${opacity}`).toBeGreaterThanOrEqual(4.5);
    }
  }

  const rowInk = color("on-surface");
  const drag = Number.parseFloat(theme["state-dragged"]) / 100;
  const dragRowSurfaces = theme === standardLightTheme || theme === standardDarkTheme
    ? ["surface-container-low", "surface"] : ["surface-container-low"];
  for (const surface of dragRowSurfaces) {
    const row = composite(rowInk, color(surface), drag);
    const muted = rgb(theme, "color-on-surface-variant-dragged", "color-on-surface-variant");
    expect(contrast(muted, row), `muted text on a dragged ${surface} row`).toBeGreaterThanOrEqual(4.5);
    for (const foreground of ["on-surface", "action", "error-action"]) {
      expect(contrast(color(foreground), row), `${foreground} on a dragged ${surface} row`).toBeGreaterThanOrEqual(4.5);
    }
  }
  const disabled = Number.parseFloat(theme["state-disabled-container"]) / 100;
  for (const surface of surfaces) {
    const container = composite(rowInk, color(surface), disabled);
    expect(contrast(color("on-disabled"), container), `disabled label on ${surface}`).toBeGreaterThanOrEqual(4.5);
  }
});

it.each(schemes)("%sのスイッチのつまみを 3:1 基準で検査する", (_, theme) => {
  const color = name => rgb(theme, `color-${name}`);
  const uncheckedThumbs = {
    hover: "color-switch-thumb-unchecked-hover",
    focus: "color-switch-thumb-unchecked-active",
    pressed: "color-switch-thumb-unchecked-active",
  };
  for (const [thumb, track, stateInk] of [
    ["outline", "surface-variant", "on-surface-variant"],
    ["on-primary", "primary", "primary-state"],
  ]) {
    for (const state of ["rest", "hover", "focus", "pressed"]) {
      const opacity = state === "rest" ? 0 : stateOpacity(theme, state);
      const stateThumb = thumb === "outline" ? uncheckedThumbs[state] : undefined;
      const ink = rgb(theme, stateThumb ?? `color-${thumb}`, `color-${thumb}`);
      const ratio = contrast(ink, composite(color(stateInk), color(track), opacity));
      expect(ratio, `${thumb} on ${track} during ${state}`).toBeGreaterThanOrEqual(3);
    }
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
    // outline-variant preserves the supplied decorative border. Essential boundaries use outline.
    for (const role of ["outline", "focus", ...(presetSchemes.some(([, value]) => value === theme) ? [] : ["outline-variant"])]) {
      expect(contrast(rgb(theme, "color-" + role), background), role + " on " + surface).toBeGreaterThanOrEqual(3);
    }
  }
});

it("keeps the mini-player progress fill distinguishable from its rail (3:1 for non-text)", () => {
  for (const [name, theme] of schemes) {
    expect(contrast(rgb(theme, "glass-on-action"), rgb(theme, "glass-progress-rail")), name).toBeGreaterThanOrEqual(3);
  }
});

const standardPalette = {
  light: parse(`
    --color-background: #f6f6f7; --color-primary-state: #1b1b1f; --color-primary: #2563eb; --color-primary-text: #2563eb;
    --color-action: #1d4ed8; --color-on-primary: #ffffff; --color-primary-container: #dbeafe; --color-on-primary-container: #1e3a8a;
    --color-secondary: #64748b; --color-accent-text: #475569; --color-on-accent: #ffffff; --color-secondary-container: #e2e8f0;
    --color-on-secondary-container: #1e293b; --color-tertiary: #b45309; --color-sub-text: #92400e; --color-on-sub: #ffffff;
    --color-tertiary-container: #fef3c7; --color-on-tertiary-container: #78350f; --color-surface: #ffffff; --color-on-surface: #1b1b1f;
    --color-surface-variant: #f6f6f7; --color-on-surface-variant: #5f6368; --color-outline: #80868b; --color-outline-variant: #80868b;
    --color-inverse-surface: #1b1b1f; --color-inverse-on-surface: #f4f4f5; --color-surface-container-lowest: #ffffff;
    --color-surface-container-low: #fdfdfd; --color-surface-container: #fbfbfb; --color-surface-container-high: #f8f8f9;
    --color-surface-container-highest: #f6f6f7; --color-scrim: rgb(0 0 0 / 50%); --glass-outline: #6f747b;
    --glass-on-surface-variant: #44474c; --glass-on-action: #1e40af; --glass-progress-rail: #c4c7cc; --glass-shadow: rgb(0 0 0 / 16%);
  `),
  dark: parse(`
    --color-background: #121214; --color-primary-state: #121214; --color-primary: #8ab4f8; --color-primary-text: #8ab4f8;
    --color-action: #a8c7fa; --color-on-primary: #121214; --color-primary-container: #1e3a5f; --color-on-primary-container: #d3e3fd;
    --color-secondary: #94a3b8; --color-accent-text: #b6c2d2; --color-on-accent: #121214; --color-secondary-container: #2f3541;
    --color-on-secondary-container: #dfe5ee; --color-tertiary: #fbbf24; --color-sub-text: #fbbf24; --color-on-sub: #121214;
    --color-tertiary-container: #452b08; --color-on-tertiary-container: #fde8b8; --color-on-disabled: #c7c9cc;
    --color-surface: #1c1c1f; --color-on-surface: #e8e8ea; --color-surface-variant: #2a2a2e; --color-on-surface-variant: #a9abb1;
    --color-outline: #84878e; --color-outline-variant: #84878e; --color-inverse-surface: #e8e8ea; --color-inverse-on-surface: #1b1b1f;
    --color-surface-container-lowest: #121214; --color-surface-container-low: #17171a; --color-surface-container: #1c1c1f;
    --color-surface-container-high: #232326; --color-surface-container-highest: #2a2a2e; --color-scrim: rgb(0 0 0 / 65%);
    --glass-outline: #9a9da4; --glass-on-surface: #e8e8ea; --glass-on-surface-variant: #d0d2d6; --glass-on-action: #d3e3fd;
    --glass-progress-rail: #5c5f66; --glass-highlight: rgb(255 255 255 / 10%); --glass-shadow: rgb(0 0 0 / 40%);
  `),
};

it("uses the specified Standard colors at first paint and in both dark paths", () => {
  expect(standardSystemDark).toEqual(standardDark);
  for (const [scheme, actual] of [["light", standardLight], ["dark", standardDark]]) {
    expect(actual).toMatchObject(standardPalette[scheme]);
    const swatch = THEME_PRESETS[0].swatches[scheme];
    expect(swatch).toEqual({
      primary: actual["color-primary"],
      secondary: actual["color-secondary"],
      accent: actual["color-tertiary"],
      surface: actual["color-surface"],
    });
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

const addedBackgrounds = {
  "mint-night": { light: "#f4f7f5", dark: "#111413" },
  "peach-sky": { light: "#fff7f2", dark: "#141218" },
};

it("provides eleven complete preset palettes with equivalent system-dark and explicit-dark selectors", () => {
  expect(THEME_PRESETS.map(preset => preset.id)).toEqual(["standard", "neon", ...newPresets]);
  for (const id of newPresets) {
    const [light] = blocks(`:root[data-theme="${id}"], :host([data-theme="${id}"])`);
    const [dark] = blocks(`:root[data-theme="${id}"][data-appearance="dark"], :host([data-theme="${id}"][data-appearance="dark"])`);
    const [system] = blocks(`:root[data-theme="${id}"]:not([data-appearance="light"]), :host([data-theme="${id}"]:not([data-appearance="light"]))`);
    expect(system, id).toEqual(dark);
    for (const token of Object.keys(neonLight)) {
      expect(light, `${id} light ${token}`).toHaveProperty(token);
      expect(dark, `${id} dark ${token}`).toHaveProperty(token);
    }
    for (const theme of [light, dark]) {
      expect(theme["color-accent"]).toBe(theme["color-secondary"]);
      expect(theme["color-sub"]).toBe(theme["color-tertiary"]);
      expect(theme["color-surface-container-lowest"]).toBe(theme["color-background"]);
      expect(theme["color-control-outline"]).toBe("var(--color-outline)");
    }
    const preset = THEME_PRESETS.find(item => item.id === id);
    for (const [scheme, theme] of [["light", light], ["dark", dark]]) {
      const swatch = preset.swatches[scheme];
      if (addedBackgrounds[id]) expect(theme["color-background"]).toBe(addedBackgrounds[id][scheme]);
      for (const [token, fill] of [["primary", swatch.primary], ["secondary", swatch.secondary], ["tertiary", swatch.accent], ["surface", swatch.surface]]) {
        expect(theme["color-" + token], `${id} ${scheme} ${token}`).toBe(fill.toLowerCase());
      }
    }
  }
});

const peachStops = ["theme-logo-start", "theme-logo-middle", "theme-logo-end"];

it.each([...schemes.slice(0, 2), ...presetSchemes])("%sの主操作の境界とロゴのグラデーションが識別できる", (name, theme) => {
  const primary = rgb(theme, "color-primary");
  const peach = name.startsWith("peach-sky ");
  const stops = (peach ? peachStops : ["theme-logo-start", "theme-logo-end"]).map(role => rgb(theme, role));
  const outline = theme["theme-logo-outline"] && theme["theme-logo-outline"] !== "none" ? rgb(theme, "theme-logo-outline") : undefined;
  if (theme["theme-filled-border"]) expect(theme["theme-filled-border"]).toBe("1px solid var(--color-outline)");
  const boundary = theme["theme-filled-border"] ? rgb(theme, "color-outline") : primary;
  for (const surface of surfaces) {
    const background = rgb(theme, "color-" + surface);
    expect(contrast(boundary, background), `primary button boundary on ${surface}`).toBeGreaterThanOrEqual(3);
    if (outline) expect(contrast(outline, background), `logo outline on ${surface}`).toBeGreaterThanOrEqual(4.5);
    for (let segment = 1; segment < stops.length; segment++) {
      for (let step = 0; step <= 10; step++) {
        const fill = composite(stops[segment], stops[segment - 1], step / 10);
        expect(contrast(fill, outline ?? background), `logo gradient ${segment}/${step} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    if (peach) expect(contrast(primary, outline ?? background), "solid logo fallback").toBeGreaterThanOrEqual(4.5);
  }
});

it.each(presetSchemes.filter(([name]) => name.startsWith("peach-sky ")))("%sの再生アイコンは3色と操作状態の上で 3:1 以上", (_, theme) => {
  expect(peachStops.map(role => theme[role])).toEqual(["#ff9a6b", "#f984b6", "#5a7bff"]);
  expect(theme["theme-playback-gradient"]).toBe("linear-gradient(to bottom right, var(--theme-logo-start), var(--theme-logo-middle), var(--theme-logo-end))");
  const icon = rgb(theme, "color-on-primary");
  const state = rgb(theme, "color-primary-state");
  const stops = peachStops.map(role => rgb(theme, role));
  for (let segment = 1; segment < stops.length; segment++) {
    for (let step = 0; step <= 10; step++) {
      const fill = composite(stops[segment], stops[segment - 1], step / 10);
      for (const opacity of [0, ...interactionOpacities(theme)]) {
        expect(contrast(icon, composite(state, fill, opacity)), `gradient ${segment}/${step} at ${opacity}`).toBeGreaterThanOrEqual(3);
      }
    }
  }
});

it.each(presetSchemes.filter(([name]) => name.startsWith("mint-night ")))("%sの選択済み操作は 4.5:1 以上", (_, theme) => {
  const ink = rgb(theme, "theme-on-selected");
  const selected = rgb(theme, "color-secondary-container");
  for (const opacity of [0, ...interactionOpacities(theme)]) {
    expect(contrast(ink, composite(ink, selected, opacity))).toBeGreaterThanOrEqual(4.5);
  }
});

it.each(presetSchemes)("%sのエラーはブランドの3色と色相で区別できる", (_, theme) => {
  const hue = color => {
    const [r, g, b] = color.map(value => value / 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
    const sector = max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    return (sector * 60 + 360) % 360;
  };
  const error = hue(rgb(theme, "color-error"));
  for (const role of ["primary", "secondary", "tertiary"]) {
    const distance = Math.abs(error - hue(rgb(theme, "color-" + role)));
    expect(Math.min(distance, 360 - distance), `error versus ${role}`).toBeGreaterThanOrEqual(40);
  }
});
