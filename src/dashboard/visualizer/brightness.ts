import { VISUALIZER_BANDS, VISUALIZER_FRAME_LENGTH } from "../../shared/visualizer-protocol";
import { createFlashLimiter } from "./policy";

const silence: number[] = Array.from({ length: VISUALIZER_FRAME_LENGTH }, (_, i) => i < 4 + VISUALIZER_BANDS ? 0 : 128);
const allowFlash = createFlashLimiter();
// Combining light and geometry can add a peak within a ramp when bands oppose.
const rampSeconds = 0.36;
const pulseMs = 135;

export function createBrightnessControl() {
  let from = silence;
  let target = silence;
  const sum = silence.map(() => 0);
  let phase = 0;
  let previousOnset = false;
  let pulseStart = -Infinity;
  let pulseGlitch = 0;
  let pulseBurst = 0;
  let glitchSeed = 0;

  function stopPulse() {
    previousOnset = false;
    pulseStart = -Infinity;
  }

  function update(
    now: number,
    elapsed: number,
    input: readonly number[] | undefined,
    { reduceFlashes, reducedMotion, glitch }: { reduceFlashes: boolean; reducedMotion: boolean; glitch: number },
  ) {
    const source = input ?? silence;
    const range = reduceFlashes ? 0.25 : 1;
    // Average each window and ramp to it over the next window. The same clock
    // bounds rising and falling slopes for all channels, even for small oscillations.
    while (elapsed > 0) {
      const slice = Math.min(elapsed, rampSeconds - phase);
      for (let i = 0; i < sum.length; i++) {
        const sample = i === 3 ? 0 : silence[i] + (source[i] - silence[i]) * range;
        sum[i] += sample * slice;
      }
      phase += slice;
      elapsed -= slice;
      if (phase >= rampSeconds) {
        from = target;
        target = sum.map(value => value / rampSeconds);
        sum.fill(0);
        phase = 0;
      }
    }
    const frame = from.map((value, i) => value + (target[i] - value) * (phase / rampSeconds));
    const level = (frame[0] + frame[1] + frame[2]) / (3 * 255);

    const effects = !!input && !reducedMotion;
    const onset = effects ? source[3] : 0;
    if (!effects) stopPulse();
    if (onset && !previousOnset && allowFlash(now, reduceFlashes)) {
      pulseStart = now;
      pulseGlitch = glitch * range;
      pulseBurst = onset / 255 * range;
      glitchSeed = Math.floor(now);
    }
    previousOnset = !!onset;
    const progress = (now - pulseStart) / pulseMs;
    const pulse = progress < 1 ? Math.sin(Math.PI * progress) : 0;

    return {
      frame,
      light: {
        exposure: 0.9 + level * 0.1,
        rim: 0.5 + frame[2] / 255 * 0.65,
        particleBrightness: 0.14 + level * 0.22,
        particleFraction: 0.25 + level * 0.75,
        bloom: 0.38 + level * 0.07,
      },
      glitch: pulseGlitch * pulse,
      glitchSeed,
      particleBurst: pulseBurst * pulse,
    };
  }

  return { update, stopPulse };
}
