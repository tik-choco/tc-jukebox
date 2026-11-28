import { createVisualizerAnalysis } from "./visualizer-analysis";
import type { VisualizerFrame } from "./visualizer-protocol";

interface CaptureMedia extends HTMLMediaElement { captureStream?: () => MediaStream }
export interface CaptureDependencies {
  createContext?: () => AudioContext;
  setTimer?: (callback: () => void, delay: number) => ReturnType<typeof setInterval>;
  clearTimer?: (timer: ReturnType<typeof setInterval>) => void;
}

/** This analysis branch has no output connection. The media element owns playback. */
export function createMediaAnalysis(media: HTMLMediaElement, emit: (frame: VisualizerFrame) => void,
  unavailable: () => void, dependencies: CaptureDependencies = {}) {
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let analyser: AnalyserNode | undefined;
  let stream: MediaStream | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let revision = 0;
  const clearTimer = dependencies.clearTimer ?? clearInterval;
  function stop() {
    revision++;
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
    source?.disconnect();
    analyser?.disconnect();
    stream?.getTracks().forEach(track => track.stop());
    if (context) void context.close().catch(() => {});
    context = undefined;
    source = undefined;
    analyser = undefined;
    stream = undefined;
  }
  return {
    stop,
    async start(): Promise<boolean> {
      stop();
      const token = revision;
      try {
        const capture = (media as CaptureMedia).captureStream;
        if (!capture) throw new Error("captureStream unavailable");
        stream = capture.call(media);
        if (!stream.getAudioTracks().length) throw new Error("audio track unavailable");
        for (const video of stream.getVideoTracks()) video.stop();
        const current = (dependencies.createContext ?? (() => new AudioContext()))();
        context = current;
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([current.resume(), new Promise<void>(resolve => { timeout = setTimeout(resolve, 750); })]);
        } finally { clearTimeout(timeout); }
        if (token !== revision) return false;
        if (current.state !== "running") throw new Error("audio context blocked");
        source = current.createMediaStreamSource(stream);
        const node = current.createAnalyser();
        analyser = node;
        node.fftSize = 2048;
        node.smoothingTimeConstant = 0;
        node.minDecibels = -100;
        node.maxDecibels = 0;
        source.connect(node);
        const analysis = createVisualizerAnalysis(current.sampleRate, node.fftSize);
        const spectrum = new Float32Array(node.frequencyBinCount);
        const waveform = new Float32Array(node.fftSize);
        let lastFrame = performance.now();
        let mutedFrames = 0;
        timer = (dependencies.setTimer ?? setInterval)(() => {
          if (token !== revision) return;
          if (current.state !== "running") { stop(); unavailable(); return; }
          if (media.paused || media.ended) return;
          try {
            const tracks = stream?.getAudioTracks() ?? [];
            if (!tracks.some(track => track.readyState !== "ended")) { stop(); unavailable(); return; }
            if (tracks.every(track => track.muted || track.readyState === "ended")) {
              if (++mutedFrames === 8) unavailable();
              return;
            }
            mutedFrames = 0;
            const now = performance.now();
            node.getFloatFrequencyData(spectrum);
            node.getFloatTimeDomainData(waveform);
            emit(analysis.process(spectrum, waveform, (now - lastFrame) / 1000));
            lastFrame = now;
          } catch { stop(); unavailable(); }
        }, 34);
        return true;
      } catch {
        if (token === revision) { stop(); unavailable(); }
        return false;
      }
    },
  };
}
export const createVisualizerCapture = createMediaAnalysis;
