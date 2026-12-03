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
      void document.exitFullscreen().catch(() => setError("全画面表示を終了できませんでした。"));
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
    } catch { setError("全画面表示に切り替えられませんでした。"); }
  }

  return <section class="visualizer" aria-label="ビジュアライザー" ref={host} data-audio={availability}>
    <div class="visualizer-stage"><canvas ref={canvas} aria-hidden="true" />
      {(typeof __DEV__ === "undefined" || __DEV__) && gameOpen && <BeatLockOverlay signal={frame} active={active} visible={visible} trackKey={trackKey} reducedMotion={gameReducedMotion} reduceFlashes={preferences.reduceFlashes} />}
    </div>
    <div class="visualizer-console glass">
      <div class="visualizer-controls">
        <label>表示モード<select aria-label="表示モード" value={preferences.mode} onChange={event => update({ mode: event.currentTarget.value as VisualizerMode })}>
          {Object.entries(visualizerModes).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
        </select></label>
        <div class="visualizer-actions">
          <button type="button" class="tonal" aria-pressed={paused} onClick={() => setPaused(!paused)}>映像を一時停止</button>
          {(typeof __DEV__ === "undefined" || __DEV__) && <button type="button" class="tonal" ref={gameToggle} aria-pressed={gameOpen} onClick={() => setGameOpen(!gameOpen)}>ミニゲーム</button>}
          <button type="button" class="tonal" disabled={document.fullscreenEnabled === false} onClick={() => void toggleFullscreen()}>{fullscreen ? "全画面を終了" : "全画面"}</button>
        </div>
      </div>
      {(typeof __DEV__ === "undefined" || __DEV__) && gameOpen && <p class="visualizer-status beat-lock-help" id="beat-lock-help">押したままなぞって最大8個ロック、離して発射。矢印キーで照準、Spaceを押してロック・離して発射。Escで終了。</p>}
      {availability === "unavailable" && <p class="visualizer-status" role="status">この再生方法では音声を解析できないため、音に合わせた動きは止めています</p>}
      {error && <p class="visualizer-status" role="alert">{error}</p>}
      <details class="visualizer-settings">
        <summary>表示設定</summary>
        <div>
          <label>動きの強さ<input type="range" min="0" max="1" step="0.05" value={preferences.intensity} onChange={event => update({ intensity: event.currentTarget.valueAsNumber })} /></label>
          <label>グリッチの強さ<input type="range" min="0" max="1" step="0.05" value={preferences.glitch} disabled={reducedMotion} onChange={event => update({ glitch: event.currentTarget.valueAsNumber })} /></label>
          <label>動き<select value={preferences.motion} onChange={event => update({ motion: event.currentTarget.value as MotionPreference })}>
            <option value="system">システム設定に合わせる</option><option value="reduced">抑える</option><option value="full">通常</option>
          </select></label>
          <label class="visualizer-check"><input type="checkbox" checked={preferences.reduceFlashes} onChange={event => update({ reduceFlashes: event.currentTarget.checked })} />点滅を抑える</label>
          <label class="visualizer-check"><input type="checkbox" checked={preferences.scanlines} onChange={event => update({ scanlines: event.currentTarget.checked })} />走査線</label>
        </div>
      </details>
    </div>
  </section>;
}
