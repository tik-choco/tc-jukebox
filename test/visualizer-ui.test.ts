// @vitest-environment happy-dom
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VisualizerPanel } from "../src/dashboard/visualizer/panel";
import { createBrightnessControl } from "../src/dashboard/visualizer/brightness";
import { createFlashLimiter, reduceMotion } from "../src/dashboard/visualizer/policy";
import { readPreferences } from "../src/dashboard/visualizer/preferences";
import type { RenderOptions } from "../src/dashboard/visualizer/renderer";

const renderer = vi.hoisted(() => ({ kind: "webgl2", render: vi.fn(), dispose: vi.fn() }));
vi.mock("../src/dashboard/visualizer/renderer", () => ({ createVisualizerRenderer: () => renderer }));

const container = document.createElement("div");
const callbacks = new Map<number, FrameRequestCallback>();
const preferences = vi.fn();
let visible: boolean;
let nextFrame: number;
let receive: (value: unknown) => void;
const disconnect = vi.fn();
const connect = vi.fn(() => ({ onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
  onDisconnect: { addListener: vi.fn() }, disconnect }));

beforeEach(() => {
  vi.clearAllMocks();
  visible = true;
  nextFrame = 0;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => !visible });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callbacks.set(++nextFrame, callback); return nextFrame; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
  vi.stubGlobal("chrome", { runtime: { connect }, storage: { local: { get: async () => ({}), set: async (value: unknown) => preferences(value) } } });
});

afterEach(() => {
  act(() => render(null, container));
  callbacks.clear();
  Reflect.deleteProperty(document, "hidden");
  vi.unstubAllGlobals();
});

async function mount(playing = true, supported = true) {
  await act(async () => render(createElement(VisualizerPanel, { playing, supported, position: 12, sourceKey: "local:sample" }), container));
}

function paint(now: number) {
  for (const [id, callback] of [...callbacks]) { callbacks.delete(id); callback(now); }
}

it("keeps a shared rolling cap of three flashes and further reduces their frequency by default", () => {
  const limiter = createFlashLimiter();
  const approved = Array.from({ length: 251 }, (_, sample) => 400 + sample * 10).filter(now => limiter(now, false));
  for (const time of approved) expect(approved.filter(now => now >= time && now < time + 1000).length).toBeLessThanOrEqual(3);
  expect(approved.slice(0, 4)).toEqual([400, 750, 1100, 1450]);
  const reduced = createFlashLimiter();
  expect([0, 350, 700, 1000, 1350, 2000].filter(now => reduced(now, true))).toEqual([0, 1000, 2000]);
});

function modulatedFrame(level: number) {
  return Array.from({ length: 164 }, (_, i) => i === 3 ? 0 : i < 36 ? level : 128 + (i % 2 ? -1 : 1) * Math.floor(level / 2));
}

function meanLightProxies(frame: readonly number[], { light }: Pick<RenderOptions, "light">) {
  const lit = light.exposure * (1 + light.bloom);
  const band = frame[4] / 255;
  const wave = Math.abs(frame[36] - 128) / 127;
  return [
    lit * (0.85 + 0.24 * frame[0] / 255) ** 2 * (0.3 + 0.2 * light.rim),
    lit * light.particleBrightness * light.particleFraction,
    lit * (0.15 + 0.35 * band + 0.035 * wave),
  ];
}

function peakTimes(values: number[]) {
  const peaks: number[] = [];
  let direction = 0;
  for (let i = 1; i < values.length; i++) {
    const delta = values[i] - values[i - 1];
    if (Math.abs(delta) < 1e-8) continue;
    if (delta < 0 && direction > 0) peaks.push((i - 1) / 60);
    direction = Math.sign(delta);
  }
  return peaks;
}

function expectAtMostThreePeaksPerSecond(values: number[]) {
  const peaks = peakTimes(values);
  for (const time of peaks) {
    expect(peaks.filter(peak => peak >= time && peak < time + 1).length).toBeLessThanOrEqual(3);
  }
}

it.each([4, 5, 6, 7, 8, 9, 10])("limits audio-only mean light cycles with %i Hz amplitude modulation", async frequency => {
  const raw: number[] = [];
  const collect = async (reduced: boolean) => {
    await mount();
    const motion = container.querySelectorAll("select")[1];
    const flashes = [...container.querySelectorAll("label")].find(label => label.textContent === "点滅を抑える")!.querySelector("input")!;
    await act(async () => {
      motion.value = "full";
      motion.dispatchEvent(new Event("change", { bubbles: true }));
      flashes.checked = reduced;
      flashes.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(preferences).toHaveBeenLastCalledWith({
      visualizerPreferences: expect.objectContaining({ motion: "full", reduceFlashes: reduced }),
    });
    const samples: number[][] = [[], [], []];
    act(() => {
      let level = 0;
      for (let i = 0; i < 360; i++) {
        if (i % 2 === 0) {
          level = Math.round(127.5 * (1 + Math.sin(2 * Math.PI * frequency * i / 60)));
          receive({ type: "visualizer-frame", values: modulatedFrame(level) });
        }
        if (!reduced) raw.push(level);
        paint(100 + i * 1000 / 60);
        const [frame, options] = renderer.render.mock.lastCall as [number[], RenderOptions];
        if (options.glitch !== 0 || options.particleBurst !== 0) throw new Error("The signal contains no onset");
        meanLightProxies(frame, options).forEach((value, mode) => samples[mode].push(value));
      }
    });
    act(() => render(null, container));
    return samples;
  };
  const full = await collect(false);
  const reduced = await collect(true);
  expect(peakTimes(raw).filter(time => time < 1).length).toBeGreaterThan(3);
  const span = (series: number[]) => Math.max(...series) - Math.min(...series);
  for (let i = 0; i < full.length; i++) {
    expectAtMostThreePeaksPerSecond(full[i]);
    expectAtMostThreePeaksPerSecond(reduced[i]);
    expect(span(reduced[i])).toBeGreaterThan(0);
    expect(span(reduced[i])).toBeLessThan(span(full[i]) * 0.4);
  }
});

it.each([4, 5, 6, 7, 8, 9, 10])("limits the ball's combined light with opposing %i Hz low and high bands", frequency => {
  const config = { reduceFlashes: false, reducedMotion: false, glitch: 1 };
  for (const phase of [0, Math.PI / 2, Math.PI, 1.5 * Math.PI]) {
    const control = createBrightnessControl();
    const input = modulatedFrame(0);
    const values = Array.from({ length: 360 }, (_, i) => {
      if (i % 2 === 0) {
        const amount = 0.5 + 0.5 * Math.sin(2 * Math.PI * frequency * i / 60 + phase);
        input[0] = Math.round(255 * amount * 0.6);
        input[2] = Math.round(255 * (1 - amount));
      }
      const sample = control.update(i * 1000 / 60, i ? 1 / 60 : 0, input, config);
      return meanLightProxies(sample.frame, sample)[0];
    });
    expectAtMostThreePeaksPerSecond(values);
  }
});

it("bounds rising and falling render inputs and holds one glitch pattern for the whole pulse", () => {
  const control = createBrightnessControl();
  const config = { reduceFlashes: false, reducedMotion: false, glitch: 0.8 };
  const low = modulatedFrame(0);
  const high = modulatedFrame(255);
  const ranges: Record<keyof RenderOptions["light"], number> = {
    exposure: 0.1, rim: 0.65, particleBrightness: 0.22, particleFraction: 0.75, bloom: 0.07,
  };
  let previous = control.update(0, 0, low, config);
  for (let i = 1; i <= 120; i++) {
    const step = 1 / 60;
    const sample = control.update(i * step * 1000, step, i < 60 ? high : low, config);
    for (const key of Object.keys(ranges) as (keyof typeof ranges)[]) {
      expect(Math.abs(sample.light[key] - previous.light[key])).toBeLessThanOrEqual(ranges[key] * step / 0.36 + 1e-8);
    }
    expect(Math.abs(sample.frame[4] - previous.frame[4])).toBeLessThanOrEqual(255 * step / 0.36 + 1e-8);
    previous = sample;
  }
  high[3] = 255;
  const start = 10_000;
  const at = (offset: number, frame = high, preferences = config) => control.update(start + offset, 0, frame, preferences);
  const opening = at(0);
  const rising = at(15);
  at(25, low);
  const blockedRetrigger = at(67.5);
  const falling = at(125);
  expect(opening.glitch).toBe(0);
  expect(rising.glitch).toBeGreaterThan(0);
  expect(blockedRetrigger.glitch).toBeCloseTo(config.glitch);
  expect(falling.glitch).toBeLessThan(rising.glitch);
  for (const sample of [rising, blockedRetrigger, falling]) expect(sample.glitchSeed).toBe(opening.glitchSeed);
  expect(at(135).glitch).toBe(0);
  expect(at(136).particleBurst).toBe(0);
  at(1000, low);
  const reduced = { ...config, reduceFlashes: true };
  const next = at(1001, high, reduced);
  expect(next.glitchSeed).not.toBe(opening.glitchSeed);
  const peak = at(1068.5, high, reduced);
  expect(peak.glitch).toBeCloseTo(config.glitch * 0.25);
  expect(peak.particleBurst).toBeCloseTo(0.25);
});

it("uses system motion by default and validates saved overrides", async () => {
  expect(readPreferences(undefined)).toMatchObject({ reduceFlashes: true, motion: "system" });
  expect(readPreferences({ mode: "toString", intensity: -2, glitch: Infinity })).toMatchObject({ mode: "ball", intensity: 0, glitch: 0.35 });
  expect(reduceMotion("system", true)).toBe(true);
  expect(reduceMotion("full", true)).toBe(false);
  await mount();
  act(() => paint(20));
  expect(renderer.render.mock.lastCall?.[1]).toMatchObject({ reducedMotion: true, glitch: 0 });
  const motion = container.querySelectorAll("select")[1];
  await act(async () => { motion.value = "full"; motion.dispatchEvent(new Event("change", { bubbles: true })); });
  const signal = Array.from({ length: 164 }, (_, index) => index < 36 ? 0 : 128);
  act(() => receive({ type: "visualizer-frame", values: signal }));
  act(() => paint(120));
  expect(renderer.render.mock.lastCall?.[1]).toMatchObject({ reducedMotion: false });
  expect(preferences).toHaveBeenCalledWith({ visualizerPreferences: expect.objectContaining({ motion: "full" }) });
});

it("stops continuous drawing and unsubscribes while paused, hidden or playback is stopped", async () => {
  await mount();
  expect(connect).toHaveBeenCalledExactlyOnceWith({ name: "visualizer" });
  act(() => paint(100));
  act(() => container.querySelector<HTMLButtonElement>(".visualizer-actions button")!.click());
  expect(disconnect).toHaveBeenCalledTimes(1);
  act(() => paint(200));
  expect(callbacks.size).toBe(0);
  act(() => container.querySelector<HTMLButtonElement>(".visualizer-actions button")!.click());
  expect(connect).toHaveBeenCalledTimes(2);
  act(() => { visible = false; document.dispatchEvent(new Event("visibilitychange")); });
  expect(disconnect).toHaveBeenCalledTimes(2);
  expect(callbacks.size).toBe(0);
  act(() => { visible = true; document.dispatchEvent(new Event("visibilitychange")); });
  expect(connect).toHaveBeenCalledTimes(3);
  await mount(false);
  expect(disconnect).toHaveBeenCalledTimes(3);
  act(() => paint(300));
  expect(callbacks.size).toBe(0);
  act(() => render(null, container));
  expect(renderer.dispose).toHaveBeenCalledOnce();
});

it("falls back to playback timing on an unavailable source and ignores invalid data", async () => {
  await mount();
  act(() => receive({ type: "visualizer-frame", values: [999] }));
  expect(container.querySelector<HTMLElement>(".visualizer")?.dataset.audio).toBe("waiting");
  act(() => receive({ type: "visualizer-unavailable" }));
  expect(container.querySelector('[role="status"]')?.textContent).toContain("音に合わせた動きは止めています");
  act(() => paint(100));
  expect(renderer.render.mock.lastCall?.[1]).toMatchObject({ time: expect.closeTo(12 * 0.15), glitch: 0 });
});

it("handles Escape only while the visualizer owns fullscreen", async () => {
  await mount(false);
  const host = container.querySelector<HTMLElement>(".visualizer")!;
  let fullscreen: Element | null = document.body;
  const exit = vi.fn(async () => { fullscreen = null; document.dispatchEvent(new Event("fullscreenchange")); });
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fullscreen });
  Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exit });
  try {
    const escape = () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); };
    act(escape);
    expect(exit).not.toHaveBeenCalled();
    fullscreen = host;
    await act(async () => { escape(); });
    expect(exit).toHaveBeenCalledOnce();
    expect(fullscreen).toBeNull();
  } finally {
    Reflect.deleteProperty(document, "fullscreenElement");
    Reflect.deleteProperty(document, "exitFullscreen");
  }
});
