import { describe, expect, it, vi } from "vitest";
import { createVisualizerRouter, isVisualizerEmbed } from "../src/background/visualizer";

const id = "abcdefghijklmnop";
const base = `chrome-extension://${id}/`;
function port(name: string, sender: chrome.runtime.MessageSender) {
  const messages: ((message: unknown) => void)[] = [];
  const disconnect: (() => void)[] = [];
  return { name, sender: { id, ...sender }, postMessage: vi.fn(),
    onMessage: { addListener: (callback: (message: unknown) => void) => messages.push(callback) },
    onDisconnect: { addListener: (callback: () => void) => disconnect.push(callback) },
    receive: (message: unknown) => messages.forEach(callback => callback(message)),
    close: () => disconnect.forEach(callback => callback()),
  } as unknown as chrome.runtime.Port & { receive(message: unknown): void; close(): void };
}
describe("visualizer source authorization and transient subscriptions", () => {
  it("only admits this extension's top-level embed origin", () => {
    const url = "https://www.youtube-nocookie.com/embed/abcdefghijk";
    expect(isVisualizerEmbed(url, [base.slice(0, -1)], base.slice(0, -1))).toBe(true);
    expect(isVisualizerEmbed(url, [base.slice(0, -1), "https://example.org"], base.slice(0, -1))).toBe(false);
    expect(isVisualizerEmbed(url, [], base.slice(0, -1))).toBe(false);
    expect(isVisualizerEmbed("https://www.youtube.com/watch?v=abcdefghijk", [base], base)).toBe(false);
  });
  it("starts only the managed tab with subscribers and stops on disconnect", () => {
    const router = createVisualizerRouter(id, () => ({ output: "tab", tabId: 7, playing: true }));
    const managed = port("visualizer-source", { frameId: 0, tab: { id: 7 } as chrome.tabs.Tab, url: "https://www.youtube.com/watch?v=abcdefghijk" });
    const other = port("visualizer-source", { frameId: 0, tab: { id: 8 } as chrome.tabs.Tab, url: "https://www.youtube.com/watch?v=abcdefghijk" });
    router.connect(managed); router.connect(other);
    expect(managed.postMessage).not.toHaveBeenCalled();
    const consumer = port("visualizer", { url: base + "dashboard.html" });
    router.connect(consumer);
    expect(managed.postMessage).toHaveBeenLastCalledWith({ type: "visualizer-control", active: true });
    expect(other.postMessage).not.toHaveBeenCalled();
    managed.receive({ type: "visualizer-frame", values: Array(164).fill(128) });
    expect(consumer.postMessage).toHaveBeenCalledWith({ type: "visualizer-frame", values: Array(164).fill(128) });
    consumer.close();
    expect(managed.postMessage).toHaveBeenLastCalledWith({ type: "visualizer-control", active: false });
    const calls = vi.mocked(consumer.postMessage).mock.calls.length;
    managed.receive({ type: "visualizer-frame", values: Array(164).fill(128) });
    expect(consumer.postMessage).toHaveBeenCalledTimes(calls);
  });
  it("rejects unknown messages, malformed values, untrusted consumers and inactive sources", () => {
    const router = createVisualizerRouter(id, () => ({ output: "local", playing: true }));
    const source = port("visualizer-source", { url: base + "offscreen.html" });
    const consumer = port("visualizer", { url: base + "dashboard.html" });
    const untrusted = port("visualizer", { url: "https://example.org/" });
    router.connect(source); router.connect(consumer); router.connect(untrusted);
    vi.mocked(consumer.postMessage).mockClear();
    source.receive({ type: "unknown", values: Array(164).fill(0) });
    source.receive({ type: "visualizer-frame", values: [1] });
    source.receive({ type: "visualizer-frame", values: Array(164).fill(NaN) });
    expect(consumer.postMessage).not.toHaveBeenCalled();
    source.receive({ type: "visualizer-frame", values: Array(164).fill(1) });
    source.receive({ type: "visualizer-frame", values: Array(164).fill(1) });
    expect(consumer.postMessage).toHaveBeenCalledTimes(1);
    expect(untrusted.postMessage).not.toHaveBeenCalled();
  });
  it("stops the old source when playback pauses or switches outputs", () => {
    let target: { output: "tab" | "local"; playing: boolean; tabId?: number } = { output: "local", playing: true };
    const router = createVisualizerRouter(id, () => target);
    const source = port("visualizer-source", { url: base + "offscreen.html" });
    router.connect(source);
    router.connect(port("visualizer", { url: base + "player.html" }));
    target = { output: "local", playing: false };
    router.sync();
    expect(source.postMessage).toHaveBeenLastCalledWith({ type: "visualizer-control", active: false });
    target = { output: "local", playing: true };
    router.sync();
    expect(source.postMessage).toHaveBeenLastCalledWith({ type: "visualizer-control", active: true });
    target = { output: "tab", playing: true, tabId: 7 };
    router.sync();
    expect(source.postMessage).toHaveBeenLastCalledWith({ type: "visualizer-control", active: false });
  });
});
