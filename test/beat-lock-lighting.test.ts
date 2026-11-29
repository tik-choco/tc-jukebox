import { afterEach, expect, it, vi } from "vitest";
import { createBeatLockLighting, createBeatLockTargetFades, createBrightnessControl } from "../src/dashboard/visualizer/brightness";
import { brightnessChangePerSecond } from "../src/dashboard/visualizer/policy";
import { createBeatLockDrawing } from "../src/dashboard/visualizer/game/drawing";
import type { BeatLockSnapshot } from "../src/dashboard/visualizer/game/engine";

const normal = { active: true, reducedMotion: false, reduceFlashes: false, glitch: 1 };

afterEach(() => vi.unstubAllGlobals());

it("composites a volley as one local stroke with bounded brightness and no reduced-motion pulse", () => {
  const strokes: number[] = [];
  const context = {
    globalAlpha: 1, setTransform() {}, clearRect() {}, beginPath() {}, arc() {}, ellipse() {}, moveTo() {}, setLineDash() {},
    stroke() { strokes.push(this.globalAlpha); },
  };
  const canvas = { getContext: () => context, closest: () => null, clientWidth: 480, clientHeight: 320 };
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  const drawing = createBeatLockDrawing(canvas as unknown as HTMLCanvasElement);
  const snapshot: BeatLockSnapshot = {
    time: 125, active: true, targets: [], result: undefined, beatInterval: undefined,
    score: 400, combo: 2, holding: false, aim: { x: 0.5, y: 0.5 },
    hits: [{ id: 1, x: 0.3, y: 0.3, band: 0, time: 125 }, { id: 2, x: 0.3, y: 0.3, band: 1, time: 125 }],
  };
  function paint(now: number, state: BeatLockSnapshot, preferences = normal) {
    strokes.length = 0;
    drawing.render(state, { now, ...preferences });
    return [...strokes];
  }
  expect(paint(10_000, snapshot)).toEqual([0.32, 0.72]);
  expect(paint(10_067.5, snapshot)).toEqual([0.32, 0.72, 0.24]);
  expect(paint(10_135, snapshot)).toEqual([0.32, 0.72]);

  const reducedFlashes = { ...normal, reduceFlashes: true };
  const next = { ...snapshot, time: 1250, hits: snapshot.hits.map(hit => ({ ...hit, time: 1250 })) };
  paint(11_125, next, reducedFlashes);
  expect(paint(11_192.5, next, reducedFlashes)).toEqual([0.32, 0.72, 0.06]);
  expect(paint(11_200, next, { ...reducedFlashes, active: false })).toEqual([0.32, 0.72]);

  const reducedMotion = { ...normal, reducedMotion: true };
  const third = { ...snapshot, time: 2500, hits: snapshot.hits.map(hit => ({ ...hit, time: 2500 })) };
  paint(12_375, third, reducedMotion);
  expect(paint(12_442.5, third, reducedMotion)).toEqual([0.32, 0.72]);
});

it("shares the rolling flash budget between game hits and audio onsets", () => {
  const lighting = createBeatLockLighting();
  const background = createBrightnessControl();
  const frame = Array.from({ length: 164 }, (_, i) => i === 3 ? 255 : i < 36 ? 0 : 128);
  const approved: number[] = [];
  for (let i = 0; i <= 260; i++) {
    const now = 20_000 + i * 10;
    if (i % 2 === 0) {
      if (lighting(now, true, normal).accepted) approved.push(now);
    } else {
      background.stopPulse();
      if (background.update(now, 0, frame, normal).glitchSeed === now) approved.push(now);
    }
  }
  expect(approved.slice(0, 5)).toEqual([20_000, 20_350, 20_700, 21_050, 21_400]);
  for (const now of approved) {
    expect(approved.filter(time => time >= now && time < now + 1000)).toHaveLength(
      Math.min(3, approved.length - approved.indexOf(now)),
    );
  }
  const strict = { ...normal, reduceFlashes: true };
  background.stopPulse();
  expect(background.update(25_000, 0, frame, strict).glitchSeed).toBe(25_000);
  expect(lighting(25_350, true, strict).accepted).toBe(false);
  expect(lighting(26_000, true, strict).accepted).toBe(true);
});

it.each([
  { name: "normal", reduceFlashes: false, reducedMotion: false, start: 40_000 },
  { name: "reduced flashes", reduceFlashes: true, reducedMotion: false, start: 60_000 },
  { name: "reduced motion", reduceFlashes: false, reducedMotion: true, start: 80_000 },
])("bounds the combined brightness of simultaneous target appearances and removals with onsets ($name)", preferences => {
  const fade = createBeatLockTargetFades<{ id: number }>();
  const background = createBrightnessControl();
  const hits = createBeatLockLighting();
  const targets = Array.from({ length: 24 }, (_, id) => ({ id }));
  const area = 0.02;
  const frame: number[] = Array.from({ length: 164 }, (_, i) => i < 36 ? 0 : 128);
  const options = { ...normal, ...preferences };
  let previousTargets = new Map<number, number>();
  let previousBackground = 0;
  let previousHit = 0;
  let fullOpacity = 0;
  let visible = fade(preferences.start, [], area, options);
  let removalStarted = false;
  for (let elapsed = 0; elapsed <= 15_000; elapsed += 16) {
    const now = preferences.start + elapsed;
    frame[3] = elapsed % 1008 === 0 ? 255 : 0;
    const lighting = background.update(now, 0.016, frame, options);
    const backgroundBrightness = 0.005 * (lighting.glitch + lighting.particleBurst);
    const hit = hits(now, elapsed === 8000, { ...options, area: 0.01 }).opacity;
    visible = fade(now, elapsed < 8000 ? targets : [], area, options);
    const currentTargets = new Map(visible.map(entry => [entry.target.id, entry.opacity]));
    const ids = new Set([...previousTargets.keys(), ...currentTargets.keys()]);
    let change = Math.abs(backgroundBrightness - previousBackground) + Math.abs(hit - previousHit) * 0.01;
    for (const id of ids) change += Math.abs((currentTargets.get(id) ?? 0) - (previousTargets.get(id) ?? 0)) * area;
    expect(change).toBeLessThanOrEqual(brightnessChangePerSecond(options) * 0.016 + 1e-10);
    fullOpacity = Math.max(fullOpacity, visible[0]?.opacity ?? 0);
    if (elapsed === 8000) removalStarted = visible.length === 24 && visible.every(entry => entry.opacity > 0);
    previousTargets = currentTargets;
    previousBackground = backgroundBrightness;
    previousHit = hit;
  }
  expect(fullOpacity).toBe(1);
  expect(removalStarted).toBe(true);
  expect(visible).toHaveLength(0);
});
