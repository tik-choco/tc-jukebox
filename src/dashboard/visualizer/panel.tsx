import { localizedMessage as t } from "../../shared/localized-message";
import { useEffect, useRef, useState } from "preact/hooks";
import { hasKeyboardDialog } from "../../shared/player-keyboard";
import { reduceMotion, shouldAnimate, type MotionPreference } from "./policy";
import { useVisualizerPreferences, visualizerModes, type VisualizerMode } from "./preferences";
import { useVisualizerDrawing } from "./use-drawing";
import { useVisualizerSource } from "./use-source";
import { BeatLockOverlay } from "./game/overlay";
import "./visualizer.css";

declare const __DEV__: boolean;

const motionQuery = "(prefers-reduced-motion: reduce)";

export function VisualizerPanel({ playing, position, supported, sourceKey, trackKey = sourceKey }: { playing: boolean; position: number; supported: boolean; sourceKey: string; trackKey?: string }) {
  const host = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [systemReduced, setSystemReduced] = useState(() => matchMedia(motionQuery).matches);
  const [fullscreen, setFullscreen] = useState(false);
  const [error, setError] = useState("");
  const [gameOpen, setGameOpen] = useState(false);
  const gameEnabled = useRef(false);
  const gameToggle = useRef<HTMLButtonElement>(null);
  gameEnabled.current = gameOpen;
  const { preferences, update } = useVisualizerPreferences();
  const active = shouldAnimate(playing, paused, visible);
  const reducedMotion = reduceMotion(preferences.motion, systemReduced);
  const gameReducedMotion = systemReduced || reducedMotion;
  const { frame, availability } = useVisualizerSource(active, supported, sourceKey);
  useVisualizerDrawing(canvas, frame, { ...preferences, active, visible, position, reducedMotion: gameOpen ? gameReducedMotion : reducedMotion });

  useEffect(() => {
    const query = matchMedia(motionQuery);
    const motionChanged = () => setSystemReduced(query.matches);
    const visibilityChanged = () => setVisible(!document.hidden);
    const fullscreenChanged = () => { setFullscreen(document.fullscreenElement === host.current); setError(""); };
    const escapeFullscreen = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || hasKeyboardDialog(event)) return;
      if (gameEnabled.current) {
        event.preventDefault();
        setGameOpen(false);
        gameToggle.current?.focus();
        return;
      }
      if (document.fullscreenElement !== host.current) return;
      event.preventDefault();
      void document.exitFullscreen().catch(() => setError(t("panelCouldNotExitFullscreen")));
    };
    query.addEventListener("change", motionChanged);
    document.addEventListener("visibilitychange", visibilityChanged);
    document.addEventListener("fullscreenchange", fullscreenChanged);
    document.addEventListener("keydown", escapeFullscreen);
    return () => {
      query.removeEventListener("change", motionChanged);
      document.removeEventListener("visibilitychange", visibilityChanged);
      document.removeEventListener("fullscreenchange", fullscreenChanged);
      document.removeEventListener("keydown", escapeFullscreen);
    };
  }, []);

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === host.current) await document.exitFullscreen();
      else await host.current?.requestFullscreen();
    } catch { setError(t("panelCouldNotEnterFullscreen")); }
  }

  return <section class="visualizer" aria-label={t("nowPlayingVisualizer")} ref={host} data-audio={availability}>
    <div class="visualizer-stage"><canvas ref={canvas} aria-hidden="true" />
      {(typeof __DEV__ === "undefined" || __DEV__) && gameOpen && <BeatLockOverlay signal={frame} active={active} visible={visible} trackKey={trackKey} reducedMotion={gameReducedMotion} reduceFlashes={preferences.reduceFlashes} />}
    </div>
    <div class="visualizer-console glass">
      <div class="visualizer-controls">
        <label>{t("panelDisplayMode")}<select aria-label={t("panelDisplayMode")} value={preferences.mode} onChange={event => update({ mode: event.currentTarget.value as VisualizerMode })}>
          {Object.entries(visualizerModes).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
        </select></label>
        <div class="visualizer-actions">
          <button type="button" class="tonal" aria-pressed={paused} onClick={() => setPaused(!paused)}>{t("panelPauseVisuals")}</button>
          {(typeof __DEV__ === "undefined" || __DEV__) && <button type="button" class="tonal" ref={gameToggle} aria-pressed={gameOpen} onClick={() => setGameOpen(!gameOpen)}>{t("panelMiniGame")}</button>}
          <button type="button" class="tonal" disabled={document.fullscreenEnabled === false} onClick={() => void toggleFullscreen()}>{fullscreen ? t("panelExitFullscreen") : t("panelFullscreen")}</button>
        </div>
      </div>
      {(typeof __DEV__ === "undefined" || __DEV__) && gameOpen && <p class="visualizer-status beat-lock-help" id="beat-lock-help">{t("panelHoldAndDragToLockOntoUpTo")}</p>}
      {availability === "unavailable" && <p class="visualizer-status" role="status">{t("panelThisPlaybackMethodCannotAnalyzeAudioSoVisuals")}</p>}
      {error && <p class="visualizer-status" role="alert">{error}</p>}
      <details class="visualizer-settings">
        <summary>{t("panelDisplaySettings")}</summary>
        <div>
          <label>{t("panelMotionIntensity")}<input type="range" min="0" max="1" step="0.05" value={preferences.intensity} onChange={event => update({ intensity: event.currentTarget.valueAsNumber })} /></label>
          <label>{t("panelGlitchIntensity")}<input type="range" min="0" max="1" step="0.05" value={preferences.glitch} disabled={reducedMotion} onChange={event => update({ glitch: event.currentTarget.valueAsNumber })} /></label>
          <label>{t("panelMotion")}<select value={preferences.motion} onChange={event => update({ motion: event.currentTarget.value as MotionPreference })}>
            <option value="system">{t("panelMatchSystemSettings")}</option><option value="reduced">{t("panelReduced")}</option><option value="full">{t("panelNormal")}</option>
          </select></label>
          <label class="visualizer-check"><input type="checkbox" checked={preferences.reduceFlashes} onChange={event => update({ reduceFlashes: event.currentTarget.checked })} />{t("panelReduceFlashing")}</label>
          <label class="visualizer-check"><input type="checkbox" checked={preferences.scanlines} onChange={event => update({ scanlines: event.currentTarget.checked })} />{t("panelScanLines")}</label>
        </div>
      </details>
    </div>
  </section>;
}
