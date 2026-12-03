import { localizedMessage as t } from "../../../shared/localized-message";
import type { RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { createBeatLock } from "./engine";
import { createBeatLockDrawing } from "./drawing";
import { MAX_BEAT_LOCK_SCORE, validBeatLockScore } from "../../../shared/beat-lock-score";
import type { BeatLockScoreResult } from "../../../shared/beat-lock-score";
import type { DashboardResult } from "../../../shared/messages";

async function saveHighScore(score: number, generation: string) {
  const result: DashboardResult | undefined = await chrome.runtime.sendMessage({
    target: "background", type: "beat-lock-save-high-score", score, generation,
  });
  if (!result?.ok) throw new Error(t("useGameCouldNotSaveTheHighScore"));
}

interface Options {
  active: boolean;
  visible: boolean;
  trackKey: string;
  reducedMotion: boolean;
  reduceFlashes: boolean;
}

function useHighScore(score: number) {
  const [best, setBest] = useState(0);
  const [ready, setReady] = useState(false);
  const maximum = useRef(0);
  const stored = useRef(0);
  const generation = useRef<string>();
  maximum.current = Math.min(MAX_BEAT_LOCK_SCORE, Math.max(maximum.current, score));
  useEffect(() => {
    let mounted = true;
    void chrome.runtime.sendMessage({ target: "background", type: "beat-lock-high-score" }).then((data: BeatLockScoreResult | undefined) => {
      if (!data?.ok) throw new Error(t("useGameCouldNotLoadTheHighScore"));
      generation.current = data.generation;
      stored.current = validBeatLockScore(data.score);
      maximum.current = Math.max(maximum.current, stored.current);
      if (!mounted) {
        if (maximum.current > stored.current) return saveHighScore(maximum.current, data.generation);
        return;
      }
      setBest(maximum.current);
      setReady(true);
    }).catch(() => { if (mounted) setReady(true); });
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    setBest(maximum.current);
    if (!ready || generation.current === undefined || maximum.current <= stored.current) return;
    const next = maximum.current;
    stored.current = next;
    void saveHighScore(next, generation.current).catch(() => { stored.current = 0; });
  }, [score, ready]);
  return Math.min(MAX_BEAT_LOCK_SCORE, Math.max(best, score));
}

export function useBeatLock(canvas: RefObject<HTMLCanvasElement>, surface: RefObject<HTMLDivElement>, signal: RefObject<number[] | undefined>, options: Options) {
  const engine = useRef(createBeatLock());
  const latest = useRef(options);
  latest.current = options;
  const [snapshot, setSnapshot] = useState(() => engine.current.snapshot());
  const [announcement, setAnnouncement] = useState("");
  const keys = useRef(new Set<string>());
  const redraw = useRef<() => void>();
  const best = useHighScore(snapshot.score);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const drawing = createBeatLockDrawing(element);
    let raf = 0;
    let lastTime: number | undefined;
    let lastAnnouncement = -Infinity;
    let announcedScore = -1;
    let announcedCombo = -1;
    let published = engine.current.snapshot();
    const schedule = () => {
      if (!raf && latest.current.visible && !document.hidden) raf = requestAnimationFrame(draw);
    };
    const draw = (now: number) => {
      raf = 0;
      const config = latest.current;
      if (!config.visible || document.hidden) { lastTime = undefined; return; }
      const elapsed = config.active && lastTime !== undefined ? Math.min(100, Math.max(0, now - lastTime)) : 0;
      lastTime = config.active ? now : undefined;
      const horizontal = Number(keys.current.has("ArrowRight")) - Number(keys.current.has("ArrowLeft"));
      const vertical = Number(keys.current.has("ArrowDown")) - Number(keys.current.has("ArrowUp"));
      if (horizontal || vertical) {
        const aim = engine.current.snapshot().aim;
        const speed = elapsed * 0.0006 / (horizontal && vertical ? Math.SQRT2 : 1);
        engine.current.setAim(aim.x + horizontal * speed, aim.y + vertical * speed);
      }
      engine.current.advance(elapsed, signal.current ?? undefined);
      const next = engine.current.snapshot();
      drawing.render(next, { now, active: config.active, reducedMotion: config.reducedMotion, reduceFlashes: config.reduceFlashes });
      if (next.score !== published.score || next.combo !== published.combo || next.result?.until !== published.result?.until || next.result?.trackKey !== published.result?.trackKey) {
        published = next;
        setSnapshot(next);
      }
      if (now - lastAnnouncement >= 1000 && (next.score !== announcedScore || next.combo !== announcedCombo)) {
        lastAnnouncement = now;
        announcedScore = next.score;
        announcedCombo = next.combo;
        setAnnouncement(t("useGameScore1Combo2", next.score, next.combo));
      }
      if (config.active) schedule();
    };
    redraw.current = () => {
      cancelAnimationFrame(raf);
      raf = 0;
      lastTime = undefined;
      schedule();
    };
    const refreshPalette = () => { drawing.invalidatePalette(); schedule(); };
    const resize = new ResizeObserver(schedule);
    resize.observe(element);
    const theme = new MutationObserver(refreshPalette);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-appearance", "style"] });
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", refreshPalette);
    surface.current?.focus({ preventScroll: true });
    schedule();
    return () => {
      redraw.current = undefined;
      cancelAnimationFrame(raf);
      engine.current.setActive(false);
      keys.current.clear();
      resize.disconnect();
      theme.disconnect();
      scheme.removeEventListener("change", refreshPalette);
      drawing.dispose();
    };
  }, []);

  useEffect(() => {
    engine.current.setTrack(options.trackKey);
    setSnapshot(engine.current.snapshot());
    redraw.current?.();
  }, [options.trackKey]);
  useEffect(() => {
    engine.current.setReducedMotion(options.reducedMotion);
    engine.current.setActive(options.active && options.visible);
    if (!options.active || !options.visible) {
      keys.current.clear();
      engine.current.cancelLock();
    }
    redraw.current?.();
  }, [options.active, options.visible, options.reducedMotion, options.reduceFlashes]);

  const cancelInput = () => { keys.current.clear(); engine.current.cancelLock(); };
  const aimAt = (event: PointerEvent) => {
    const rect = surface.current?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) engine.current.setAim((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
  };
  return { snapshot, best, announcement, engine: engine.current, keys: keys.current, cancelInput, aimAt };
}
