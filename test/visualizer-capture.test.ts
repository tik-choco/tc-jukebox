// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMediaAnalysis } from "../src/shared/visualizer-capture";

afterEach(() => vi.useRealTimers());
function fixture() {
  const stopTrack = vi.fn();
  const stopVideo = vi.fn();
  const track = { readyState: "live", muted: false, stop: stopTrack };
  const stream = { getAudioTracks: () => [track], getTracks: () => [track], getVideoTracks: () => [{ stop: stopVideo }] } as unknown as MediaStream;
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const analyser = { fftSize: 2048, frequencyBinCount: 1024, disconnect: vi.fn(),
    getFloatFrequencyData: vi.fn((data: Float32Array) => data.fill(-30)),
    getFloatTimeDomainData: vi.fn((data: Float32Array) => data.fill(0)) };
  const context = { resume: vi.fn(async () => {}), close: vi.fn(async () => {}), state: "running", sampleRate: 48_000,
    createMediaStreamSource: vi.fn(() => source), createMediaElementSource: vi.fn(), createAnalyser: vi.fn(() => analyser),
    destination: {} };
  const audio = document.createElement("audio");
  Object.defineProperty(audio, "paused", { value: false, configurable: true });
  const capture = vi.fn(() => stream);
  Object.assign(audio, { captureStream: capture });
  const emit = vi.fn();
  const unavailable = vi.fn();
  const session = createMediaAnalysis(audio, emit, unavailable, { createContext: () => context as unknown as AudioContext });
  return { session, context, source, analyser, audio, capture, emit, unavailable, stopTrack, stopVideo, track };
}

describe("captureStream visualizer branch", () => {
  it("captures without rerouting playback and sends at most 30 frames each second", async () => {
    vi.useFakeTimers();
    const f = fixture();
    expect(await f.session.start()).toBe(true);
    expect(f.capture).toHaveBeenCalledOnce();
    expect(f.stopVideo).toHaveBeenCalledOnce();
    expect(f.context.createMediaStreamSource).toHaveBeenCalledOnce();
    expect(f.context.createMediaElementSource).not.toHaveBeenCalled();
    expect(f.source.connect).toHaveBeenCalledExactlyOnceWith(f.analyser);
    vi.advanceTimersByTime(1000);
    expect(f.emit).toHaveBeenCalledTimes(29);
    expect(f.source.connect).not.toHaveBeenCalledWith(f.context.destination);
    f.session.stop();
    vi.advanceTimersByTime(1000);
    expect(f.emit).toHaveBeenCalledTimes(29);
    expect(f.context.close).toHaveBeenCalledOnce();
    expect(f.source.disconnect).toHaveBeenCalledOnce();
    expect(f.analyser.disconnect).toHaveBeenCalledOnce();
    expect(f.stopTrack).toHaveBeenCalledOnce();
  });
  it("does not send until subscribed start or while playback is paused", async () => {
    vi.useFakeTimers();
    const f = fixture();
    vi.advanceTimersByTime(1000);
    expect(f.capture).not.toHaveBeenCalled();
    expect(f.emit).not.toHaveBeenCalled();
    await f.session.start();
    Object.defineProperty(f.audio, "paused", { value: true });
    vi.advanceTimersByTime(1000);
    expect(f.emit).not.toHaveBeenCalled();
    f.session.stop();
  });
  it("reports capture exceptions without creating an audio context", async () => {
    const f = fixture();
    f.capture.mockImplementation(() => { throw new DOMException("tainted", "SecurityError"); });
    expect(await f.session.start()).toBe(false);
    expect(f.unavailable).toHaveBeenCalledOnce();
    expect(f.context.resume).not.toHaveBeenCalled();
  });
  it("releases capture tracks when autoplay leaves the context suspended", async () => {
    const f = fixture();
    f.context.state = "suspended";
    expect(await f.session.start()).toBe(false);
    expect(f.unavailable).toHaveBeenCalledOnce();
    expect(f.stopTrack).toHaveBeenCalledOnce();
    expect(f.context.close).toHaveBeenCalledOnce();
  });
  it("bounds an autoplay resume promise which never resolves", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.context.state = "suspended";
    f.context.resume.mockImplementation(() => new Promise<void>(() => {}));
    const pending = f.session.start();
    await vi.advanceTimersByTimeAsync(750);
    expect(await pending).toBe(false);
    expect(f.unavailable).toHaveBeenCalledOnce();
    expect(f.context.close).toHaveBeenCalledOnce();
  });
  it("reports missing capture support and missing audio tracks", async () => {
    const f = fixture();
    Object.assign(f.audio, { captureStream: undefined });
    expect(await f.session.start()).toBe(false);
    Object.assign(f.audio, { captureStream: () => ({ getAudioTracks: () => [], getTracks: () => [] }) });
    expect(await f.session.start()).toBe(false);
    expect(f.unavailable).toHaveBeenCalledTimes(2);
    expect(f.context.createMediaStreamSource).not.toHaveBeenCalled();
  });
  it("closes analysis if a running context later stops", async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.session.start();
    f.context.state = "suspended";
    vi.advanceTimersByTime(34);
    expect(f.unavailable).toHaveBeenCalledOnce();
    expect(f.context.close).toHaveBeenCalledOnce();
    expect(f.emit).not.toHaveBeenCalled();
  });
  it("marks muted tracks unavailable and resumes when they can supply samples", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.track.muted = true;
    expect(await f.session.start()).toBe(true);
    vi.advanceTimersByTime(500);
    expect(f.unavailable).toHaveBeenCalledOnce();
    expect(f.emit).not.toHaveBeenCalled();
    f.track.muted = false;
    vi.advanceTimersByTime(34);
    expect(f.emit).toHaveBeenCalledOnce();
    f.session.stop();
  });
  it("discards a pending start after stop", async () => {
    const f = fixture();
    let resume!: () => void;
    f.context.resume.mockImplementation(() => new Promise<void>(resolve => { resume = resolve; }));
    const pending = f.session.start();
    f.session.stop();
    resume();
    expect(await pending).toBe(false);
    expect(f.context.createMediaStreamSource).not.toHaveBeenCalled();
    expect(f.unavailable).not.toHaveBeenCalled();
  });
});
