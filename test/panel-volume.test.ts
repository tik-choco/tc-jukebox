// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PanelOutbound, PlayerView } from "../src/shared/messages";

vi.mock("../src/panel/embed", () => ({ createPanelEmbed: () => ({}) }));
vi.mock("../src/panel/visibility", () => ({ guardPanelVisibility: () => ({ stop: vi.fn(), load: vi.fn(), command: vi.fn(), observe: vi.fn() }) }));
let receive: (message: PanelOutbound) => void;
const postMessage = vi.fn();
const state: PlayerView = {
  playing: false, volume: 80, muted: false, position: 0, duration: 0,
  queueIndex: -1, queueLength: 0, nearbyPeers: 0, onlinePeers: 0,
  network: "offline", needsGesture: false, overlayEnabled: true,
};
const slider = () => document.querySelector<HTMLInputElement>('[aria-label="音量"]')!;
const speaker = () => document.querySelector<HTMLButtonElement>(".volume-mute")!;
beforeEach(async () => {
  vi.resetModules();
  postMessage.mockClear();
  document.body.replaceChildren();
  const app = document.createElement("main");
  app.id = "app";
  document.body.append(app);
  vi.stubGlobal("chrome", { storage: { local: { get: vi.fn(async () => ({ settings: { playbackTarget: "tab" } })) }, onChanged: { addListener: vi.fn() } }, runtime: {
    connect: () => ({ postMessage, onMessage: { addListener: (listener: typeof receive) => { receive = listener; } }, onDisconnect: { addListener: vi.fn() } }),
    openOptionsPage: vi.fn(),
  } });
  await import("../src/panel/main");
  receive({ type: "state", state: { ...state }, queue: [] });
});
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("offers volume, mute, wheel and arrows while the queue is empty", () => {
  expect(slider().disabled).toBe(false);
  expect(slider().value).toBe("80");
  slider().value = "40";
  slider().dispatchEvent(new Event("input", { bubbles: true }));
  expect(postMessage).toHaveBeenLastCalledWith({ type: "panel-command", cmd: "volume", value: 40 });
  speaker().click();
  expect(postMessage).toHaveBeenLastCalledWith({ type: "panel-command", cmd: "mute", value: undefined });
  speaker().dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true, cancelable: true }));
  expect(postMessage).toHaveBeenLastCalledWith({ type: "panel-command", cmd: "volume", value: 45 });
  slider().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
  expect(postMessage).toHaveBeenLastCalledWith({ type: "panel-command", cmd: "volume", value: 40 });
});

it("updates controls on every shared state message even when the queue is unchanged", () => {
  receive({ type: "state", state: { ...state, volume: 15, muted: true }, queue: [] });
  expect(slider().value).toBe("15");
  expect(slider().getAttribute("aria-valuetext")).toBe("15%");
  expect(speaker().getAttribute("aria-pressed")).toBe("true");
  receive({ type: "state", state: { ...state, volume: 95, muted: false }, queue: [] });
  expect(slider().value).toBe("95");
  expect(speaker().getAttribute("aria-pressed")).toBe("false");
});

