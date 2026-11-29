import { VISUALIZER_BANDS, VISUALIZER_FRAME_LENGTH } from "../../shared/visualizer-protocol";
import { createBrightnessChangeLimiter, createFlashLimiter, type BrightnessPreferences } from "./policy";

const silence: number[] = Array.from({ length: VISUALIZER_FRAME_LENGTH }, (_, i) => i < 4 + VISUALIZER_BANDS ? 0 : 128);
const allowFlash = createFlashLimiter();
const allowBrightnessChange = createBrightnessChangeLimiter();
// Combining light and geometry can add a peak within a ramp when bands oppose.
const rampSeconds = 0.36;
const pulseMs = 135;

function pulseLevel(now: number, start: number) {
  const progress = (now - start) / pulseMs;
  return progress >= 0 && progress < 1 ? Math.sin(Math.PI * progress) : 0;
}

export function createBeatLockLighting() {
  let start = -Infinity;
  let opacity = 0;

  return (now: number, hit: boolean, { active, reducedMotion, reduceFlashes, area = 0.01 }: {
    active: boolean; reducedMotion: boolean; reduceFlashes: boolean; area?: number;
  }) => {
    const accepted = active && !reducedMotion && hit && allowFlash(now, reduceFlashes);
    if (!active || reducedMotion) start = -Infinity;
    else if (accepted) start = now;
    // The hit is a thin local outline, composited at most once per pixel.
    const desired = pulseLevel(now, start) * (reduceFlashes ? 0.06 : 0.24);
    const change = desired - opacity;
    const requested = Math.abs(change) * area;
    const allowed = allowBrightnessChange(now, requested, { reducedMotion, reduceFlashes });
    opacity = allowed >= requested ? desired : opacity + Math.sign(change) * allowed / area;
    return { accepted, opacity };
  };
}

/** Keep visual copies of removed targets until their shared-budget fade completes. */
export function createBeatLockTargetFades<T extends { id: number }>() {
  const visible = new Map<number, { target: T; opacity: number }>();
  let previous: number | undefined;
  return (now: number, targets: readonly T[], area: number, preferences: BrightnessPreferences) => {
    const elapsed = previous === undefined ? 0 : Math.max(0, Math.min(100, now - previous));
    previous = now;
    const current = new Set(targets.map(target => target.id));
    for (const target of targets) {
      const entry = visible.get(target.id);
      if (entry) entry.target = target;
      else visible.set(target.id, { target, opacity: 0 });
    }
    const fadeMs = preferences.reducedMotion ? 1200 : preferences.reduceFlashes ? 900 : 360;
    const changes = [...visible.values()].map(entry => {
      const desired = current.has(entry.target.id) ? 1 : 0;
      return Math.sign(desired - entry.opacity) * Math.min(Math.abs(desired - entry.opacity), elapsed / fadeMs);
    });
    // Absolute changes add even when some targets appear while others disappear.
    const requested = changes.reduce((sum, change) => sum + Math.abs(change) * area, 0);
    const allowed = allowBrightnessChange(now, requested, preferences);
    const fraction = requested ? allowed / requested : 0;
    let index = 0;
    for (const [id, entry] of visible) {
      entry.opacity = Math.max(0, Math.min(1, entry.opacity + changes[index++] * fraction));
      if (!current.has(id) && entry.opacity <= 1e-9) visible.delete(id);
    }
    return [...visible.values()];
  };
}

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
  let outputGlitch = 0;
  let outputBurst = 0;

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
    const pulse = pulseLevel(now, pulseStart);
    const glitchChange = pulseGlitch * pulse - outputGlitch;
    const burstChange = pulseBurst * pulse - outputBurst;
    // Conservative screen-average estimate for the sparse onset effects.
    const requested = 0.005 * (Math.abs(glitchChange) + Math.abs(burstChange));
    const allowed = allowBrightnessChange(now, requested, { reduceFlashes, reducedMotion });
    const fraction = requested ? allowed / requested : 1;
    outputGlitch = allowed >= requested ? pulseGlitch * pulse : outputGlitch + glitchChange * fraction;
    outputBurst = allowed >= requested ? pulseBurst * pulse : outputBurst + burstChange * fraction;

    return {
      frame,
      light: {
        exposure: 0.9 + level * 0.1,
        rim: 0.5 + frame[2] / 255 * 0.65,
        particleBrightness: 0.14 + level * 0.22,
        particleFraction: 0.25 + level * 0.75,
        bloom: 0.38 + level * 0.07,
      },
      glitch: outputGlitch,
      glitchSeed,
      particleBurst: outputBurst,
    };
  }

  return { update, stopPulse };
}
