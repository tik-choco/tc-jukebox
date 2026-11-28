import { afterEach, describe, expect, it, vi } from "vitest";
import { connectVisualizerSource } from "../src/content/visualizer-source";

const captures = vi.hoisted(() => ({ make: vi.fn() }));
vi.mock("../src/shared/visualizer-capture", () => ({ createVisualizerCapture: captures.make }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
function setup() {
  vi.useFakeTimers();
  const messages: ((message: unknown) => void)[] = [];
  const disconnects: (() => void)[] = [];
  const port = { postMessage: vi.fn(), disconnect: vi.fn(),
    onMessage: { addListener: (callback: (message: unknown) => void) => messages.push(callback) },
    onDisconnect: { addListener: (callback: () => void) => disconnects.push(callback) } };
  const capture = { start: vi.fn(async () => true), stop: vi.fn() };
  captures.make.mockReturnValue(capture);
  vi.stubGlobal("chrome", { runtime: { connect: vi.fn(() => port) } });
  const media = new EventTarget() as HTMLMediaElement;
  return { port, capture, media, control: (active: boolean) => messages.forEach(callback => callback({ type: "visualizer-control", active })),
    disconnect: () => disconnects.forEach(callback => callback()) };
}
describe("visualizer source lifetime", () => {
  it("captures only while background enables subscriptions and blocks late emissions", () => {
    const env = setup();
    const dispose = connectVisualizerSource(() => env.media);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(captures.make).not.toHaveBeenCalled();
    env.control(true);
    expect(captures.make).toHaveBeenCalledTimes(1);
    const emit = captures.make.mock.calls[0][1] as (values: number[]) => void;
    emit(Array(164).fill(0));
    expect(env.port.postMessage).toHaveBeenCalledTimes(1);
    env.control(false);
    expect(vi.getTimerCount()).toBe(0);
    emit(Array(164).fill(0));
    expect(env.port.postMessage).toHaveBeenCalledTimes(1);
    expect(env.capture.stop).toHaveBeenCalled();
    dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("retries newly available media and disposes resources on disconnect", () => {
    const env = setup();
    let media: HTMLMediaElement | undefined;
    const dispose = connectVisualizerSource(() => media);
    env.control(true);
    expect(env.port.postMessage).toHaveBeenCalledWith({ type: "visualizer-unavailable" });
    media = env.media;
    vi.advanceTimersByTime(500);
    expect(env.capture.start).toHaveBeenCalledTimes(1);
    media.dispatchEvent(new Event("playing"));
    expect(env.capture.start).toHaveBeenCalledTimes(2);
    env.disconnect();
    expect(env.capture.stop).toHaveBeenCalled();
    dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
