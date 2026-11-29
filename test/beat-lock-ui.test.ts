// @vitest-environment happy-dom
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VisualizerPanel } from "../src/dashboard/visualizer/panel";
import type { BeatLockSnapshot } from "../src/dashboard/visualizer/game/engine";
import { installPlayerKeyboard } from "../src/shared/player-keyboard";

const draw = vi.hoisted(() => ({ render: vi.fn(), dispose: vi.fn(), invalidatePalette: vi.fn() }));
vi.mock("../src/dashboard/visualizer/game/drawing", () => ({ createBeatLockDrawing: () => draw }));
vi.mock("../src/dashboard/visualizer/renderer", () => ({
  createVisualizerRenderer: () => ({ kind: "webgl2", render() {}, dispose() {} }),
}));

const root = document.createElement("div");
const callbacks = new Map<number, FrameRequestCallback>();
const write = vi.fn(async (_data: Record<string, unknown>) => ({ ok: true }));
const read = vi.fn<() => Promise<{ ok: true; score: number; generation: string }>>();
let receive: (message: unknown) => void;
let visible: boolean;
let reduced: boolean;
let now: number;
let frameId: number;

beforeEach(() => {
  vi.clearAllMocks();
  document.body.append(root);
  visible = true;
  reduced = false;
  now = 100;
  frameId = 0;
  read.mockResolvedValue({ ok: true, score: 50, generation: "test-generation" });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => !visible });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion") && reduced, addEventListener() {}, removeEventListener() {},
  }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callbacks.set(++frameId, callback); return frameId; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
  vi.stubGlobal("chrome", {
    storage: { local: { get: async () => ({}), set: vi.fn() } },
    runtime: { sendMessage: (request: Record<string, unknown>) => request.type === "beat-lock-high-score" ? read() : write(request),
      connect: () => ({ onMessage: { addListener(listener: typeof receive) { receive = listener; } },
      onDisconnect: { addListener() {} }, disconnect() {}, }) },
  });
});

afterEach(() => {
  act(() => render(null, root));
  root.remove();
  callbacks.clear();
  Reflect.deleteProperty(document, "hidden");
  vi.unstubAllGlobals();
});

async function panel(playing = true, trackKey = "track:a") {
  await act(async () => render(createElement(VisualizerPanel, {
    playing, supported: true, position: 12, sourceKey: `${trackKey}:local`, trackKey,
  }), root));
}

function toggle() {
  return [...root.querySelectorAll("button")].find(button => button.textContent === "ミニゲーム")!;
}

function surface() { return root.querySelector<HTMLElement>(".beat-lock")!; }

function key(type: string, value: string, target: EventTarget = surface()) {
  const event = new KeyboardEvent(type, { key: value, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function paint(frames = 1) {
  act(() => {
    for (let i = 0; i < frames; i++) {
      now += 20;
      for (const [id, callback] of [...callbacks]) { callbacks.delete(id); callback(now); }
    }
  });
}

function drawState() { return draw.render.mock.lastCall?.[0] as BeatLockSnapshot; }

function signal() {
  act(() => receive({ type: "visualizer-frame", values: Array.from({ length: 164 }, (_, i) => i === 0 ? 210 : i < 36 ? 0 : 128) }));
}

it("opens from the default-off toggle, restores focus on Escape, and stops drawing after close", async () => {
  await panel();
  expect(toggle().getAttribute("aria-pressed")).toBe("false");
  expect(surface()).toBeNull();
  await act(async () => toggle().click());
  expect(toggle().getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(surface());
  expect(root.querySelector(".beat-lock-help")?.textContent).toContain("Space");
  paint();
  key("keydown", "Escape", document);
  expect(surface()).toBeNull();
  expect(toggle().getAttribute("aria-pressed")).toBe("false");
  expect(document.activeElement).toBe(toggle());
  expect(draw.dispose).toHaveBeenCalledOnce();
  paint(3);
  expect(draw.render).toHaveBeenCalledOnce();
});

it("opens keyboard help with ?, leaves Escape to the dialog, and keeps Beat Lock running", async () => {
  const command = vi.fn();
  const remove = installPlayerKeyboard({ getState: () => undefined, command });
  try {
    await panel();
    await act(async () => toggle().click());
    signal();
    paint(2);
    const before = drawState();

    expect(key("keydown", "?").defaultPrevented).toBe(true);
    const dialog = document.querySelector<HTMLDialogElement>("dialog.player-shortcuts[open]")!;
    expect(dialog).not.toBeNull();
    for (const value of [" ", "ArrowRight"]) {
      expect(key("keydown", value).defaultPrevented).toBe(false);
      expect(key("keyup", value).defaultPrevented).toBe(false);
    }
    paint(4);
    expect(drawState().aim).toEqual(before.aim);
    expect(drawState().score).toBe(0);
    expect(command).not.toHaveBeenCalled();

    const close = dialog.querySelector("button")!;
    expect(key("keydown", "Escape", close).defaultPrevented).toBe(false);
    // The browser dispatches cancel as the default action of Escape.
    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    expect(dialog.isConnected).toBe(false);
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(surface());
    expect(drawState().time).toBeGreaterThan(before.time);
  } finally {
    remove();
    document.querySelector("dialog.player-shortcuts")?.remove();
  }
});

it("locks and fires with arrows and Space, throttles announcements, and saves and reloads the highest score", async () => {
  await panel();
  await act(async () => toggle().click());
  await vi.waitFor(() => expect(root.querySelector(".beat-lock-best")?.textContent).toBe("50"));
  signal();
  paint();
  const target = drawState().targets[0];
  expect(target).toBeDefined();
  expect(key("keydown", " ").defaultPrevented).toBe(true);
  const horizontal = target.x < 0.5 ? "ArrowLeft" : "ArrowRight";
  key("keydown", horizontal);
  paint(Math.round(Math.abs(target.x - 0.5) / 0.012));
  key("keyup", horizontal);
  const vertical = target.y < 0.5 ? "ArrowUp" : "ArrowDown";
  key("keydown", vertical);
  paint(Math.round(Math.abs(target.y - 0.5) / 0.012));
  key("keyup", vertical);
  expect(drawState().targets[0].locked).toBe(true);
  expect(drawState().score).toBe(0);
  key("keyup", " ");
  await act(async () => paint(8));
  expect(root.querySelector(".beat-lock-score")?.textContent).toBe("100");
  expect(root.querySelector(".beat-lock-combo")?.textContent).toBe("1");
  expect(root.querySelector("[aria-live='polite']")?.textContent).toBe("得点 0、コンボ 0");
  await vi.waitFor(() => expect(write).toHaveBeenLastCalledWith({
    target: "background", type: "beat-lock-save-high-score", score: 100, generation: "test-generation",
  }));
  paint(50);
  expect(root.querySelector("[aria-live='polite']")?.textContent).toBe("得点 100、コンボ 1");
  await panel(true, "track:b");
  expect(root.querySelector(".beat-lock-result")?.textContent).toContain("100");
  expect(root.querySelector(".beat-lock-score")?.textContent).toBe("0");
  key("keydown", "Escape", document);
  read.mockResolvedValue({ ok: true, score: 100, generation: "test-generation" });
  await act(async () => toggle().click());
  await vi.waitFor(() => expect(root.querySelector(".beat-lock-best")?.textContent).toBe("100"));
});

it("honors reduced motion and freezes the game on playback pause or a hidden tab", async () => {
  reduced = true;
  await panel();
  await act(async () => toggle().click());
  expect(surface().dataset.reducedMotion).toBe("true");
  signal();
  paint(11);
  const before = drawState();
  expect(draw.render.mock.lastCall?.[1]).toMatchObject({ reducedMotion: true, reduceFlashes: true });
  expect(before.targets[0].progress).toBeCloseTo(200 / 15_300);
  await panel(false);
  paint(10);
  expect(drawState().time).toBe(before.time);
  expect(root.querySelector(".beat-lock-paused")).not.toBeNull();
  expect(callbacks.size).toBe(0);
  await panel();
  paint(2);
  const active = drawState();
  expect(active.time).toBe(before.time + 20);
  act(() => { visible = false; document.dispatchEvent(new Event("visibilitychange")); });
  paint(10);
  expect(drawState()).toBe(active);
  expect(callbacks.size).toBe(0);
  act(() => { visible = true; document.dispatchEvent(new Event("visibilitychange")); });
  paint(2);
  expect(drawState().time).toBe(active.time + 20);
});

it("locks through a touch drag and fires only when the captured pointer is released", async () => {
  await panel();
  await act(async () => toggle().click());
  const element = surface();
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 300, 200));
  const capture = vi.spyOn(element, "setPointerCapture").mockImplementation(() => {});
  vi.spyOn(element, "hasPointerCapture").mockReturnValue(true);
  const release = vi.spyOn(element, "releasePointerCapture").mockImplementation(() => {});
  const pointer = (type: string, x: number, y: number) => act(() => {
    element.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: "touch", button: 0,
      clientX: 10 + x * 300, clientY: 20 + y * 200,
    }));
  });

  signal();
  paint();
  const target = drawState().targets[0];
  pointer("pointerdown", 0.5, 0.5);
  pointer("pointermove", target.x, target.y);
  paint();
  expect(capture).toHaveBeenCalledWith(7);
  expect(drawState().targets[0].locked).toBe(true);
  key("keydown", " ");
  key("keyup", " ");
  paint();
  expect(drawState().targets[0].queued).toBe(false);
  pointer("pointerup", target.x, target.y);
  paint(8);
  expect(release).toHaveBeenCalledWith(7);
  expect(drawState().score).toBe(100);
});
