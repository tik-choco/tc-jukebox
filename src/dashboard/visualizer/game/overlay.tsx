import { localizedMessage as t } from "../../../shared/localized-message";
import type { RefObject } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { hasKeyboardDialog } from "../../../shared/player-keyboard";
import { useBeatLock } from "./use-game";
import "./game.css";

interface Props {
  signal: RefObject<number[] | undefined>;
  active: boolean;
  visible: boolean;
  trackKey: string;
  reducedMotion: boolean;
  reduceFlashes: boolean;
}

const gameKeys = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " "]);

export function BeatLockOverlay({ signal, ...options }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const pointer = useRef<number>();
  const input = useRef<"keyboard" | "pointer">();
  const game = useBeatLock(canvas, surface, signal, options);
  const { snapshot } = game;
  const cancel = () => {
    const captured = pointer.current;
    pointer.current = undefined;
    input.current = undefined;
    game.cancelInput();
    if (captured !== undefined && surface.current?.hasPointerCapture(captured)) surface.current.releasePointerCapture(captured);
  };
  useEffect(() => { if (!options.active || !options.visible) cancel(); }, [options.active, options.visible]);
  return <div class="beat-lock" ref={surface} tabIndex={0} role="group" aria-label={t("overlayBeatLock")} aria-describedby="beat-lock-help" data-reduced-motion={options.reducedMotion}
    onKeyDown={event => {
      if (!gameKeys.has(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      if (hasKeyboardDialog(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!options.active) return;
      if (event.key === " ") {
        if (!event.repeat && input.current === undefined) { input.current = "keyboard"; game.engine.startLock(); }
      }
      else game.keys.add(event.key);
    }}
    onKeyUp={event => {
      if (!gameKeys.has(event.key)) return;
      if (hasKeyboardDialog(event)) {
        if (input.current === "keyboard" || game.keys.size) cancel();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.key === " ") {
        if (input.current === "keyboard") { input.current = undefined; game.engine.release(); }
      }
      else game.keys.delete(event.key);
    }}
    onBlur={cancel}
    onPointerDown={event => {
      if (!options.active || input.current !== undefined || event.button !== 0) return;
      event.preventDefault();
      surface.current?.focus({ preventScroll: true });
      pointer.current = event.pointerId;
      input.current = "pointer";
      event.currentTarget.setPointerCapture(event.pointerId);
      game.aimAt(event);
      game.engine.startLock();
    }}
    onPointerMove={event => { if (input.current === undefined || input.current === "pointer" && pointer.current === event.pointerId) game.aimAt(event); }}
    onPointerUp={event => {
      if (pointer.current !== event.pointerId) return;
      game.aimAt(event);
      pointer.current = undefined;
      input.current = undefined;
      game.engine.release();
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    }}
    onPointerCancel={cancel}
    onLostPointerCapture={() => { if (input.current === "pointer") cancel(); }}>
    <canvas class="beat-lock-canvas" ref={canvas} aria-hidden="true" />
    <div class="beat-lock-hud" aria-hidden="true">
      <strong>{t("overlayBeatLock")}</strong>
      <span>{t("overlayScore")}<b class="beat-lock-score">{snapshot.score.toLocaleString()}</b></span>
      <span>{t("overlayCombo")}<b class="beat-lock-combo">{snapshot.combo}</b></span>
      <span>{t("overlayHighScore")}<b class="beat-lock-best">{game.best.toLocaleString()}</b></span>
    </div>
    {(snapshot.result || !options.active) && <div class="beat-lock-footer">
      {snapshot.result && <p class="beat-lock-result">{t("overlayPreviousTrack")}{snapshot.result.score.toLocaleString()}{t("overlayPoints")}</p>}
      {!options.active && <p class="beat-lock-paused">{t("overlayPaused")}</p>}
    </div>}
    <span class="beat-lock-announcement" aria-live="polite" aria-atomic="true">{game.announcement}</span>
  </div>;
}
