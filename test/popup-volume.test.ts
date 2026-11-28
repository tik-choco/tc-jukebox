// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { popupFixture } from "./popup-fixture";

let popup: Awaited<ReturnType<typeof popupFixture>>;
beforeEach(async () => { popup = await popupFixture(); });
afterEach(() => {
  popup.cleanup();
  vi.useRealTimers();
});
const slider = () => popup.container.querySelector<HTMLInputElement>('[aria-label="音量"]')!;
const speaker = () => popup.container.querySelector<HTMLButtonElement>(".volume-mute")!;

it("provides shared volume and mute before any track is queued", async () => {
  await popup.mount();
  expect(slider().value).toBe("80");
  expect(slider().getAttribute("aria-valuetext")).toBe("80%");
  await popup.act(async () => {
    slider().value = "45";
    slider().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await popup.flush();
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd: "volume", value: 45 });
  expect(popup.data.state.volume).toBe(45);
  await popup.act(async () => { speaker().click(); });
  await popup.flush();
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd: "mute" });
  expect(speaker().getAttribute("aria-pressed")).toBe("true");
});

it("reflects the same volume and mute received from another player surface", async () => {
  await popup.mount();
  popup.data.state.volume = 20;
  popup.data.state.muted = true;
  await popup.notify();
  expect(slider().value).toBe("20");
  expect(slider().getAttribute("aria-valuetext")).toBe("20%");
  expect(speaker().getAttribute("aria-pressed")).toBe("true");
  await popup.act(async () => { speaker().dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true, cancelable: true })); });
  await popup.flush();
  expect(popup.data.state.volume).toBe(25);
  await popup.act(async () => { slider().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })); });
  await popup.flush();
  expect(popup.data.state.volume).toBe(20);
});

it.each(["pagehide", "visibilitychange"])("sends the last volume when the popup closes early via %s", async event => {
  await popup.mount();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");

  for (const value of ["10", "30"]) {
    slider().value = value;
    slider().dispatchEvent(new Event("input", { bubbles: true }));
  }
  vi.advanceTimersByTime(20);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(popup.data.state.volume).toBe(10);

  if (event === "pagehide") {
    window.dispatchEvent(new Event("pagehide"));
  } else {
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  }
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "player-command", cmd: "volume", value: 30 });
  expect(popup.data.state.volume).toBe(30);
  await popup.flush();
});
