// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { installPlayerKeyboard } from "../src/shared/player-keyboard";
import type { PlayerView } from "../src/shared/messages";

const state: PlayerView = { playing: false, position: 20, duration: 100, volume: 50, muted: false, queueIndex: 0, queueLength: 1, network: "offline", nearbyPeers: 0, onlinePeers: 0, needsGesture: false, overlayEnabled: true };
afterEach(() => { document.body.replaceChildren(); });

it.each([
  [" ", false, "toggle", undefined], ["k", false, "toggle", undefined], ["N", true, "next", undefined], ["P", true, "prev", undefined],
  ["ArrowLeft", false, "seek", 15], ["ArrowRight", false, "seek", 25], ["ArrowUp", false, "volume", 55], ["ArrowDown", false, "volume", 45], ["m", false, "mute", undefined],
])("handles %s", (key, shiftKey, cmd, value) => {
  const command = vi.fn();
  const remove = installPlayerKeyboard({ getState: () => state, command });
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  document.dispatchEvent(event);
  expect(command).toHaveBeenCalledWith(cmd, ...(value === undefined ? [] : [value]));
  expect(event.defaultPrevented).toBe(true);
  remove();
});

it.each(["input", "textarea", "select", "contenteditable"])("ignores editing in %s", tag => {
  const command = vi.fn();
  const remove = installPlayerKeyboard({ getState: () => state, command });
  const input = document.createElement(tag === "contenteditable" ? "div" : tag);
  if (tag === "contenteditable") input.setAttribute("contenteditable", "true");
  const child = tag === "contenteditable" ? input.appendChild(document.createElement("span")) : input;
  document.body.append(input);
  for (const key of [" ", "k", "N", "P", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "m", "?"]) child.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey: key === "N" || key === "P", bubbles: true }));
  expect(command).not.toHaveBeenCalled();
  remove();
});

it("opens help and preserves extension modifier shortcuts", () => {
  const command = vi.fn();
  const help = vi.fn();
  const remove = installPlayerKeyboard({ getState: () => state, command, help });
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "P", altKey: true, shiftKey: true, bubbles: true }));
  expect(help).toHaveBeenCalledOnce();
  expect(command).not.toHaveBeenCalled();
  remove();
});

it("preserves Space activation on focused buttons and ignores IME composition", () => {
  const command = vi.fn();
  const remove = installPlayerKeyboard({ getState: () => state, command });
  const button = document.createElement("button");
  document.body.append(button);
  const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
  button.dispatchEvent(space);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", isComposing: true, bubbles: true }));
  expect(space.defaultPrevented).toBe(false);
  expect(command).not.toHaveBeenCalled();
  remove();
});
