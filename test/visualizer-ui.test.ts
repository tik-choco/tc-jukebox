// @vitest-environment happy-dom
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VisualizerPanel } from "../src/dashboard/visualizer/panel";
import { createFlashLimiter, reduceMotion } from "../src/dashboard/visualizer/policy";
import { readPreferences } from "../src/dashboard/visualizer/preferences";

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
