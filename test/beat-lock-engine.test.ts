import { describe, expect, it } from "vitest";
import { chainMultiplier, createBeatLock, MAX_LOCKS, MAX_TARGETS, TARGET_LIFETIME } from "../src/dashboard/visualizer/game/engine";

const silence = [0, 0, 0, 0];
const pulse = [180, 160, 140, 255];
function game(seed = 123) {
  const engine = createBeatLock(seed);
  engine.setTrack("first-track");
  engine.setActive(true);
  return engine;
}
function spawn(engine: ReturnType<typeof game>, count = 1) {
  for (let index = 0; index < count; index++) {
    engine.advance(1, silence);
    engine.advance(350, pulse);
  }
}
function lock(engine: ReturnType<typeof game>, count: number) {
  const targets = engine.snapshot().targets.slice(0, count);
  engine.setAim(targets[0].x, targets[0].y);
  engine.startLock();
  for (const target of targets) engine.setAim(target.x, target.y);
}

describe("Beat Lock engine", () => {
  it("spawns deterministic band-colored targets from analysis rises and bounds the target count", () => {
    const first = game();
    const second = game();
    spawn(first, 12);
    spawn(second, 12);
    expect(first.snapshot()).toEqual(second.snapshot());
    expect(first.snapshot().targets).toHaveLength(MAX_TARGETS);
    expect(first.snapshot().targets.slice(0, 3).map(target => target.band)).toEqual([0, 1, 2]);
    const silent = game();
    silent.advance(1000, silence);
    expect(silent.snapshot().targets).toHaveLength(0);
    const different = game(456);
    spawn(different, 12);
    expect(first.snapshot().targets).not.toEqual(different.snapshot().targets);
  });

  it("does not spawn from sustained energy without a new rise", () => {
    const engine = game();
    engine.advance(1, pulse);
    for (let index = 0; index < 10; index++) engine.advance(400, pulse);
    expect(engine.snapshot().targets).toHaveLength(3);
  });

  it("locks at most eight targets and queues a simultaneous shot on release", () => {
    const engine = game();
    spawn(engine, 4);
    lock(engine, 12);
    expect(engine.snapshot().targets.filter(target => target.locked)).toHaveLength(MAX_LOCKS);
    const due = engine.release()!;
    expect(engine.snapshot().holding).toBe(false);
    expect(engine.snapshot().targets.filter(target => target.queued)).toHaveLength(MAX_LOCKS);
    expect(engine.snapshot().score).toBe(0);
    engine.advance(due - engine.snapshot().time - 1);
    expect(engine.snapshot().hits).toHaveLength(0);
    engine.advance(1);
    expect(engine.snapshot().hits).toHaveLength(MAX_LOCKS);
    expect(new Set(engine.snapshot().hits.map(hit => hit.time))).toEqual(new Set([due]));
    expect(engine.snapshot().score).toBe(6400);
  });

  it("aligns shots to the next 125ms grid when no beat is estimated", () => {
    const engine = game();
    spawn(engine);
    lock(engine, 1);
    const due = engine.release()!;
    expect(due % 125).toBe(0);
    expect(due).toBeGreaterThan(engine.snapshot().time);
    expect(due - engine.snapshot().time).toBeLessThanOrEqual(125);
  });

  it("estimates a stable beat and schedules against its phase, then falls back when stale", () => {
    const engine = game();
    engine.advance(100, pulse);
    for (let index = 0; index < 3; index++) {
      engine.advance(1, silence);
      engine.advance(499, pulse);
    }
    expect(engine.snapshot().beatInterval).toBe(500);
    engine.advance(30, silence);
    lock(engine, 1);
    expect(engine.release()).toBe(2100);
    engine.advance(1500);
    expect(engine.snapshot().beatInterval).toBeUndefined();
    lock(engine, 1);
    expect(engine.release()! % 125).toBe(0);
  });

  it.each([[1, 1], [2, 2], [3, 2], [4, 4], [7, 4], [8, 8]])("uses the %i-target score multiplier %i", (count, multiplier) => {
    expect(chainMultiplier(count)).toBe(multiplier);
    const engine = game();
    spawn(engine, Math.ceil(count / 3));
    lock(engine, count);
    const locked = engine.snapshot().targets.filter(target => target.locked).length;
    const due = engine.release()!;
    engine.advance(due - engine.snapshot().time);
    expect(engine.snapshot().score).toBe(locked * 100 * chainMultiplier(locked));
    expect(engine.snapshot().combo).toBe(locked);
  });

  it("resets the combo when an unshot target reaches the center", () => {
    const engine = game();
    spawn(engine);
    lock(engine, 1);
    const due = engine.release()!;
    engine.advance(due - engine.snapshot().time);
    expect(engine.snapshot().combo).toBeGreaterThan(0);
    engine.advance(TARGET_LIFETIME);
    expect(engine.snapshot().combo).toBe(0);
    expect(engine.snapshot().targets).toHaveLength(0);
    expect(engine.snapshot().active).toBe(true);
    expect(engine.snapshot().score).toBeGreaterThan(0);
  });

  it("freezes targets and queued hits while inactive and resumes without advancing the paused time", () => {
    const engine = game();
    spawn(engine);
    lock(engine, 1);
    const due = engine.release()!;
    engine.setActive(false);
    const paused = engine.snapshot();
    engine.advance(100_000, pulse);
    expect(engine.snapshot()).toEqual(paused);
    engine.startLock();
    expect(engine.snapshot().holding).toBe(false);
    engine.setActive(true);
    engine.advance(due - engine.snapshot().time);
    expect(engine.snapshot().score).toBeGreaterThan(0);
  });

  it("separates track results and clears locks, queued shots and beat estimates", () => {
    const engine = game();
    spawn(engine);
    lock(engine, 1);
    const due = engine.release()!;
    engine.advance(due - engine.snapshot().time);
    const completed = engine.snapshot();
    engine.setTrack("second-track");
    expect(engine.snapshot()).toMatchObject({ score: 0, combo: 0, targets: [], hits: [], holding: false, result: {
      trackKey: "first-track", score: completed.score, combo: completed.combo, until: completed.time + 4000,
    } });
    engine.setTrack("second-track");
    expect(engine.snapshot().result?.score).toBe(completed.score);
    engine.advance(4000);
    expect(engine.snapshot().result).toBeUndefined();
  });

  it("reduces target travel without jumping positions or changing beat time", () => {
    const normal = game();
    const reduced = game();
    spawn(normal);
    spawn(reduced);
    const before = reduced.snapshot().targets[0];
    reduced.setReducedMotion(true);
    expect(reduced.snapshot().targets[0]).toEqual(before);
    normal.advance(3000);
    reduced.advance(3000);
    expect(reduced.snapshot().time).toBe(normal.snapshot().time);
    expect(reduced.snapshot().targets[0].progress).toBeCloseTo(normal.snapshot().targets[0].progress / 1.7);
  });

  it("cancels held locks without firing and protects the internal state from snapshot mutations", () => {
    const engine = game();
    spawn(engine);
    lock(engine, 1);
    engine.cancelLock();
    expect(engine.release()).toBeUndefined();
    expect(engine.snapshot().targets.every(target => !target.locked && !target.queued)).toBe(true);
    const snapshot = engine.snapshot();
    snapshot.targets[0].x = -100;
    snapshot.aim.x = -100;
    expect(engine.snapshot().targets[0].x).toBeGreaterThanOrEqual(0);
    expect(engine.snapshot().aim.x).toBeGreaterThanOrEqual(0);
  });
});
