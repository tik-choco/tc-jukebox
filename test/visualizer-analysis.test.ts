import { describe, expect, it } from "vitest";
import { createVisualizerAnalysis, logarithmicBands } from "../src/shared/visualizer-analysis";
import { isVisualizerFrame, isVisualizerMessage } from "../src/shared/visualizer-protocol";

const rate = 48_000;
function tone(frequency: number, db = -12) {
  const bins = new Float32Array(1024).fill(-Infinity);
  bins[Math.round(frequency * 2048 / rate)] = db;
  const wave = Float32Array.from({ length: 2048 }, (_, index) => Math.sin(index * frequency * Math.PI * 2 / rate) * 0.25);
  return { bins, wave };
}
const silent = new Float32Array(1024).fill(-Infinity);
const flat = new Float32Array(2048);

describe("visualizer analysis", () => {
  it("splits the logarithmic spectrum into 32 valid ascending ranges", () => {
    const bands = logarithmicBands(rate);
    expect(bands).toHaveLength(32);
    expect(bands.every(([from, to]) => from >= 1 && to > from && to <= 1024)).toBe(true);
    expect(bands.every(([from], index) => index === 0 || from >= bands[index - 1][0])).toBe(true);
  });
  it.each([[94, 0], [1008, 1], [6000, 2]])("assigns a synthetic %i Hz tone to band %i", (frequency, band) => {
    const analysis = createVisualizerAnalysis(rate);
    const { bins, wave } = tone(frequency);
    let result = analysis.process(bins, wave);
    for (let count = 0; count < 10; count++) result = analysis.process(bins, wave);
    expect(result[band]).toBeGreaterThan(80);
    expect(result.slice(0, 3).filter((_, index) => index !== band)).toEqual([0, 0]);
    expect(isVisualizerFrame(result)).toBe(true);
  });
  it("follows recent peaks and recovers sensitivity as they decay", () => {
    const analysis = createVisualizerAnalysis(rate, 2048, { attack: 0.001, release: 0.001, peakRelease: 0.5 });
    analysis.process(tone(94, 0).bins, flat);
    const first = analysis.process(tone(94, -30).bins, flat)[0];
    let recovered = first;
    for (let count = 0; count < 90; count++) recovered = analysis.process(tone(94, -30).bins, flat)[0];
    expect(recovered).toBeGreaterThan(first + 30);
  });
  it("downsamples the waveform to 128 bounded samples", () => {
    const { bins, wave } = tone(94);
    const result = createVisualizerAnalysis(rate).process(bins, wave);
    expect(result.slice(36)).toHaveLength(128);
    expect(Math.min(...result.slice(36))).toBeLessThan(110);
    expect(Math.max(...result.slice(36))).toBeGreaterThan(145);
  });
  it("uses attack for rising levels and a slower release for falling levels", () => {
    const analysis = createVisualizerAnalysis(rate, 2048, { attack: 0.1, release: 0.5 });
    const first = analysis.process(tone(94).bins, flat)[0];
    let settled = first;
    for (let count = 0; count < 20; count++) settled = analysis.process(tone(94).bins, flat)[0];
    const release = analysis.process(silent, flat)[0];
    expect(first).toBeGreaterThan(0);
    expect(settled).toBeGreaterThan(first);
    expect(release).toBeGreaterThan(settled * 0.85);
    expect(release).toBeLessThan(settled);
  });
  it("detects low-frequency flux against an adaptive threshold without retriggering sustained tones", () => {
    const analysis = createVisualizerAnalysis(rate);
    analysis.process(silent, flat);
    expect(analysis.process(tone(94).bins, flat)[3]).toBe(255);
    for (let count = 0; count < 15; count++) expect(analysis.process(tone(94).bins, flat)[3]).toBe(0);
    for (let count = 0; count < 30; count++) analysis.process(silent, flat);
    expect(analysis.process(tone(94).bins, flat)[3]).toBe(255);
  });
  it("keeps silence at zero and byte payloads below 700 serialized bytes", () => {
    const result = createVisualizerAnalysis(rate).process(silent, flat);
    expect(result.slice(0, 36)).toEqual(new Array(36).fill(0));
    expect(result.slice(36)).toEqual(new Array(128).fill(128));
    expect(JSON.stringify({ type: "visualizer-frame", values: new Array(164).fill(255) }).length).toBeLessThan(700);
  });
});

describe("visualizer message validation", () => {
  it("accepts only bounded integer arrays and known exact envelopes", () => {
    const values = new Array(164).fill(128);
    expect(isVisualizerMessage({ type: "visualizer-frame", values })).toBe(true);
    expect(isVisualizerMessage({ type: "visualizer-control", active: true })).toBe(true);
    expect(isVisualizerMessage({ type: "visualizer-unavailable" })).toBe(true);
    for (const sample of [NaN, Infinity, -1, 256, 0.5, "1", null]) {
      expect(isVisualizerFrame([sample, ...values.slice(1)])).toBe(false);
    }
    for (const sample of [null, {}, values.slice(1), new Array(164), new Uint8Array(164)]) expect(isVisualizerFrame(sample)).toBe(false);
    for (const message of [{ type: "other", values }, { type: "visualizer-control", active: 1 },
      { type: "visualizer-frame", values, extra: "ignored" }, { type: "visualizer-unavailable", values }]) {
      expect(isVisualizerMessage(message)).toBe(false);
    }
  });
});
