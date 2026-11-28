import { useEffect, useRef, useState } from "preact/hooks";
import { reduceMotion, shouldAnimate, type MotionPreference } from "./policy";
import { useVisualizerPreferences, visualizerModes, type VisualizerMode } from "./preferences";
import { useVisualizerDrawing } from "./use-drawing";
import { useVisualizerSource } from "./use-source";
import "./visualizer.css";

const motionQuery = "(prefers-reduced-motion: reduce)";

export function VisualizerPanel({ playing, position, supported, sourceKey }: { playing: boolean; position: number; supported: boolean; sourceKey: string }) {
  const host = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [systemReduced, setSystemReduced] = useState(() => matchMedia(motionQuery).matches);
  const [fullscreen, setFullscreen] = useState(false);
  const [error, setError] = useState("");
  const { preferences, update } = useVisualizerPreferences();
  const active = shouldAnimate(playing, paused, visible);
  const reducedMotion = reduceMotion(preferences.motion, systemReduced);
  const { frame, availability } = useVisualizerSource(active, supported, sourceKey);
  useVisualizerDrawing(canvas, frame, { ...preferences, active, visible, position, reducedMotion });

  useEffect(() => {
    const query = matchMedia(motionQuery);
    const motionChanged = () => setSystemReduced(query.matches);
    const visibilityChanged = () => setVisible(!document.hidden);
    const fullscreenChanged = () => { setFullscreen(document.fullscreenElement === host.current); setError(""); };
    const escapeFullscreen = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.fullscreenElement !== host.current) return;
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
    <div class="visualizer-stage"><canvas ref={canvas} aria-hidden="true" /></div>
    <div class="visualizer-console glass">
      <div class="visualizer-controls">
        <label>表示モード<select aria-label="表示モード" value={preferences.mode} onChange={event => update({ mode: event.currentTarget.value as VisualizerMode })}>
          {Object.entries(visualizerModes).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
        </select></label>
        <div class="visualizer-actions">
          <button type="button" class="tonal" aria-pressed={paused} onClick={() => setPaused(!paused)}>映像を一時停止</button>
          <button type="button" class="tonal" disabled={document.fullscreenEnabled === false} onClick={() => void toggleFullscreen()}>{fullscreen ? "全画面を終了" : "全画面"}</button>
        </div>
      </div>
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
