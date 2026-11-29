/** Beat Lock uses only active simulation milliseconds and normalized coordinates. */
export const MAX_LOCKS = 8;
export const MAX_TARGETS = 24;
export const LOCK_RADIUS = 0.065;
export const TARGET_LIFETIME = 9000;

type Band = 0 | 1 | 2;
export interface BeatLockTarget {
  id: number;
  x: number;
  y: number;
  band: Band;
  progress: number;
  locked: boolean;
  queued: boolean;
}
export interface BeatLockHit { id: number; x: number; y: number; band: Band; time: number }
export interface BeatLockResult { trackKey: string; score: number; combo: number; until: number }
export interface BeatLockSnapshot {
  time: number;
  score: number;
  combo: number;
  active: boolean;
  aim: { x: number; y: number };
  holding: boolean;
  targets: readonly BeatLockTarget[];
  hits: readonly BeatLockHit[];
  result: BeatLockResult | undefined;
  beatInterval: number | undefined;
}
interface Target extends BeatLockTarget { originX: number; originY: number }
interface Shot { ids: number[]; time: number; multiplier: number }

export function chainMultiplier(count: number) {
  if (count >= 8) return 8;
  if (count >= 4) return 4;
  if (count >= 2) return 2;
  return 1;
}

const clamp = (value: number) => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0.5));

export function createBeatLock(seed = 0xbea710c) {
  let randomState = seed >>> 0;
  let time = 0;
  let active = false;
  let reducedMotion = false;
  let trackKey: string | undefined;
  let score = 0;
  let combo = 0;
  let bestCombo = 0;
  let nextId = 0;
  let holding = false;
  let aim = { x: 0.5, y: 0.5 };
  let targets: Target[] = [];
  let shots: Shot[] = [];
  let hits: BeatLockHit[] = [];
  let result: BeatLockResult | undefined;
  let previousLevels = [0, 0, 0];
  let lastSpawn = [-Infinity, -Infinity, -Infinity];
  let previousOnset = false;
  let lastBeat: number | undefined;
  let beatInterval: number | undefined;
  let intervals: number[] = [];

  function random() {
    randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
    return randomState / 0x100000000;
  }

  function lockAlong(from: typeof aim, to: typeof aim) {
    if (!holding || !active) return;
    let locked = targets.filter(target => target.locked).length;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const lengthSquared = dx * dx + dy * dy;
    for (const target of targets) {
      if (locked >= MAX_LOCKS) break;
      if (target.locked || target.queued) continue;
      const projection = lengthSquared ? clamp(((target.x - from.x) * dx + (target.y - from.y) * dy) / lengthSquared) : 0;
      if (Math.hypot(target.x - from.x - projection * dx, target.y - from.y - projection * dy) <= LOCK_RADIUS) {
        target.locked = true;
        locked++;
      }
    }
  }

  function cancelLock() {
    holding = false;
    for (const target of targets) target.locked = false;
  }

  function analyse(frame: readonly number[]) {
    const onset = frame[3] > 0;
    const risingOnset = onset && !previousOnset;
    if (risingOnset) {
      if (lastBeat !== undefined) {
        const interval = time - lastBeat;
        if (interval >= 250 && interval <= 1200) {
          intervals.push(interval);
          intervals = intervals.slice(-4);
          const mean = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
          beatInterval = intervals.length >= 2 && intervals.every(value => Math.abs(value - mean) <= mean * 0.2) ? mean : undefined;
        } else {
          intervals = [];
          beatInterval = undefined;
        }
      }
      lastBeat = time;
    }
    previousOnset = onset;
    for (let index = 0; index < 3; index++) {
      const level = frame[index];
      const rising = level - previousLevels[index] >= 18;
      if (level >= 35 && (rising || risingOnset) && time - lastSpawn[index] >= 300 && targets.length < MAX_TARGETS) {
        const angle = -Math.PI / 2 + index * Math.PI * 2 / 3 + (random() - 0.5) * 0.7;
        const radius = 0.39 + random() * 0.05;
        const x = 0.5 + Math.cos(angle) * radius;
        const y = 0.5 + Math.sin(angle) * radius;
        targets.push({ id: ++nextId, x, y, originX: x, originY: y, band: index as Band, progress: 0, locked: false, queued: false });
        lastSpawn[index] = time;
      }
      previousLevels[index] = level;
    }
  }

  function advance(elapsedMs: number, frame?: readonly number[]) {
    if (!active || !Number.isFinite(elapsedMs) || elapsedMs < 0) return;
    time += elapsedMs;
    if (result && time >= result.until) result = undefined;
    if (beatInterval && lastBeat !== undefined && time - lastBeat > beatInterval * 2.5) beatInterval = undefined;
    for (const target of targets) {
      target.progress = clamp(target.progress + elapsedMs / (TARGET_LIFETIME * (reducedMotion ? 1.7 : 1)));
      target.x = target.originX + (0.5 - target.originX) * target.progress;
      target.y = target.originY + (0.5 - target.originY) * target.progress;
    }
    for (const shot of shots) {
      if (shot.time > time) continue;
      const caught = targets.filter(target => shot.ids.includes(target.id));
      for (const target of caught) hits.push({ id: target.id, x: target.x, y: target.y, band: target.band, time: shot.time });
      score += caught.length * 100 * shot.multiplier;
      combo += caught.length;
      bestCombo = Math.max(bestCombo, combo);
      targets = targets.filter(target => !shot.ids.includes(target.id));
    }
    shots = shots.filter(shot => shot.time > time);
    if (targets.some(target => target.progress >= 1 && !target.queued)) combo = 0;
    targets = targets.filter(target => target.progress < 1 || target.queued);
    hits = hits.filter(hit => time - hit.time < 600).slice(-MAX_TARGETS);
    if (frame && frame.length >= 4 && frame.slice(0, 4).every(value => Number.isFinite(value) && value >= 0 && value <= 255)) analyse(frame);
    lockAlong(aim, aim);
  }

  function release() {
    if (!active || !holding) return undefined;
    holding = false;
    const locked = targets.filter(target => target.locked);
    if (!locked.length) return undefined;
    const interval = beatInterval ?? 125;
    const phase = beatInterval ? lastBeat ?? 0 : 0;
    const due = phase + (Math.floor((time - phase) / interval) + 1) * interval;
    shots.push({ ids: locked.map(target => target.id), time: due, multiplier: chainMultiplier(locked.length) });
    for (const target of locked) { target.locked = false; target.queued = true; }
    return due;
  }

  function setTrack(key: string) {
    if (trackKey === key) return;
    if (trackKey !== undefined) result = { trackKey, score, combo: bestCombo, until: time + 4000 };
    trackKey = key;
    score = combo = bestCombo = 0;
    targets = [];
    shots = [];
    hits = [];
    cancelLock();
    previousLevels = [0, 0, 0];
    lastSpawn = [-Infinity, -Infinity, -Infinity];
    previousOnset = false;
    lastBeat = beatInterval = undefined;
    intervals = [];
  }

  function snapshot(): BeatLockSnapshot {
    return {
      time, score, combo, active, aim: { ...aim }, holding,
      targets: targets.map(({ originX: _originX, originY: _originY, ...target }) => target),
      hits: hits.map(hit => ({ ...hit })), result: result && { ...result }, beatInterval,
    };
  }

  return {
    setTrack,
    setActive(value: boolean) { active = value; if (!active) cancelLock(); },
    setReducedMotion(value: boolean) { reducedMotion = value; },
    advance,
    setAim(x: number, y: number) { const next = { x: clamp(x), y: clamp(y) }; lockAlong(aim, next); aim = next; },
    startLock() { if (active) { holding = true; lockAlong(aim, aim); } },
    release,
    cancelLock,
    snapshot,
  };
}
