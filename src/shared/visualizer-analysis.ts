import { VISUALIZER_BANDS, VISUALIZER_WAVEFORM, type VisualizerFrame } from "./visualizer-protocol";

export interface AnalysisOptions { attack?: number; release?: number; peakRelease?: number }
const clamp = (value: number, minimum = 0, maximum = 1) => Math.max(minimum, Math.min(maximum, value));
const byte = (value: number) => Math.round(clamp(value) * 255);

export function logarithmicBands(sampleRate: number, fftSize = 2048): [number, number][] {
  const limit = Math.min(20_000, sampleRate / 2);
  return Array.from({ length: VISUALIZER_BANDS }, (_, index) => {
    const from = Math.floor(20 * (limit / 20) ** (index / VISUALIZER_BANDS) * fftSize / sampleRate);
    const to = Math.ceil(20 * (limit / 20) ** ((index + 1) / VISUALIZER_BANDS) * fftSize / sampleRate);
    return [Math.max(1, from), Math.max(from + 1, Math.min(fftSize / 2, to))];
  });
}

/** dt and smoothing constants are seconds, independent of delivery frame rate. */
export function createVisualizerAnalysis(sampleRate: number, fftSize = 2048, options: AnalysisOptions = {}) {
  const bands = logarithmicBands(sampleRate, fftSize);
  const smooth = new Float64Array(VISUALIZER_BANDS + 3);
  const previous = new Float64Array(fftSize / 2);
  let peak = 0.035;
  let fluxAverage = 0;
  let sinceOnset = 1;
  const attack = Math.max(0.001, options.attack ?? 0.025);
  const release = Math.max(0.001, options.release ?? 0.25);
  const peakRelease = Math.max(0.001, options.peakRelease ?? 2);

  return {
    process(frequencyDb: Float32Array, waveform: Float32Array, delta = 1 / 30): VisualizerFrame {
      const dt = clamp(delta, 0.001, 0.25);
      const amplitudes = Float64Array.from(frequencyDb, value => Number.isFinite(value) ? 10 ** (clamp(value, -100, 0) / 20) : 0);
      const energy = (from: number, to: number) => {
        let power = 0;
        const end = Math.min(amplitudes.length, Math.max(from + 1, to));
        for (let index = from; index < end; index++) power += amplitudes[index] ** 2;
        return Math.sqrt(power / Math.max(1, end - from));
      };
      const lowEnd = Math.max(2, Math.ceil(150 * fftSize / sampleRate));
      const midEnd = Math.ceil(2000 * fftSize / sampleRate);
      const raw = [energy(1, lowEnd), energy(lowEnd, midEnd), energy(midEnd, amplitudes.length),
        ...bands.map(([from, to]) => energy(from, to))];
      peak = Math.max(0.035, peak * Math.exp(-dt / peakRelease), ...raw);
      const levels = raw.map((level, index) => {
        // Normalization follows recent peaks while the logarithm preserves quiet detail.
        const normalized = clamp(1 + 20 * Math.log10(Math.max(1e-6, level / peak)) / 60);
        const seconds = normalized > smooth[index] ? attack : release;
        smooth[index] += (normalized - smooth[index]) * (1 - Math.exp(-dt / seconds));
        return byte(smooth[index]);
      });
      let flux = 0;
      for (let index = 1; index < Math.min(lowEnd, amplitudes.length); index++) {
        flux += Math.max(0, amplitudes[index] - previous[index]);
      }
      flux /= Math.max(1, lowEnd - 1);
      sinceOnset += dt;
      const onset = flux > Math.max(0.008, fluxAverage * 1.7) && sinceOnset >= 0.18;
      if (onset) sinceOnset = 0;
      fluxAverage += (flux - fluxAverage) * (1 - Math.exp(-dt / 0.7));
      previous.set(amplitudes.subarray(0, previous.length));
      const wave = Array.from({ length: VISUALIZER_WAVEFORM }, (_, index) => {
        const sample = waveform[Math.floor(index * waveform.length / VISUALIZER_WAVEFORM)] ?? 0;
        return Math.round(128 + clamp(Number.isFinite(sample) ? sample : 0, -1, 1) * 127);
      });
      return [...levels.slice(0, 3), onset ? 255 : 0, ...levels.slice(3), ...wave];
    },
  };
}
