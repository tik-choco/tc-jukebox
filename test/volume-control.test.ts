// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVolumeControl, volumeControlStyles } from "../src/shared/volume-control";

describe("shared volume controls", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); document.body.replaceChildren(); });

  function mount(options = {}) {
    const send = vi.fn();
    const control = createVolumeControl(send, options);
    document.body.append(control.element);
    const slider = control.element.querySelector<HTMLInputElement>("input");
    const mute = control.element.querySelector<HTMLButtonElement>("button")!;
    return { ...control, send, slider, mute };
  }

  it("shows shared state with accessible values and a mute toggle", () => {
    const control = mount();
    expect(control.slider?.value).toBe("80");
    expect(control.slider?.getAttribute("aria-label")).toBe("音量");
    const ends = control.element.querySelectorAll(".volume-end");
    expect(ends).toHaveLength(2);
    expect([...ends].every(icon => icon.getAttribute("aria-hidden") === "true")).toBe(true);
    control.update(35, true);
    expect(control.slider?.getAttribute("aria-valuetext")).toBe("35%");
    expect(control.mute.getAttribute("aria-pressed")).toBe("true");
    expect(control.mute.getAttribute("aria-label")).toBe("ミュートを解除");
    const mutedIcon = control.mute.querySelector("path")?.getAttribute("d");
    control.update(35, false);
    expect(control.mute.querySelector("path")?.getAttribute("d")).not.toBe(mutedIcon);
    control.update(0, false);
    expect(control.mute.querySelector("path")?.getAttribute("d")).toBe(mutedIcon);
    control.mute.click();
    expect(control.send).toHaveBeenCalledWith("mute");
  });

  it("throttles drag inputs to 100ms and sends the final value", () => {
    const control = mount();
    for (const value of [10, 20, 30]) {
      control.slider!.value = String(value);
      control.slider!.dispatchEvent(new Event("input"));
    }
    expect(control.send.mock.calls).toEqual([["volume", 10]]);
    vi.advanceTimersByTime(99);
    expect(control.send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(control.send.mock.calls).toEqual([["volume", 10], ["volume", 30]]);
    expect(control.slider?.getAttribute("aria-valuetext")).toBe("30%");
  });

  it("steps arrow keys and speaker wheel by five with bounds", () => {
    const control = mount();
    control.update(98, false);
    const up = new KeyboardEvent("keydown", { key: "ArrowUp", cancelable: true });
    control.slider!.dispatchEvent(up);
    expect(up.defaultPrevented).toBe(true);
    expect(control.send).toHaveBeenLastCalledWith("volume", 100);
    control.slider!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", cancelable: true }));
    expect(control.send).toHaveBeenLastCalledWith("volume", 95);
    const wheel = new WheelEvent("wheel", { deltaY: 10, bubbles: true, cancelable: true });
    control.mute.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(control.send).toHaveBeenLastCalledWith("volume", 90);
    control.element.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 }));
    expect(control.send).toHaveBeenCalledTimes(3);
    control.update(90, false);
    control.update(2, false);
    control.mute.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 }));
    expect(control.send).toHaveBeenLastCalledWith("volume", 0);
  });

  it.each(["change", "pointerup", "keyup", "blur", "destroy", "flush"])("flushes a pending drag on %s within 100ms", end => {
    const control = mount();
    for (const value of [10, 30]) {
      control.slider!.value = String(value);
      control.slider!.dispatchEvent(new Event("input"));
    }
    vi.advanceTimersByTime(20);
    if (end === "destroy") control.destroy();
    else if (end === "flush") control.flush();
    else control.slider!.dispatchEvent(new Event(end));
    expect(control.send.mock.calls).toEqual([["volume", 10], ["volume", 30]]);
    vi.advanceTimersByTime(1000);
    expect(control.send).toHaveBeenCalledTimes(2);
    control.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the local value and arrow-key baseline through delayed older notifications", () => {
    const control = mount();
    control.update(80, false);
    control.slider!.value = "60";
    control.slider!.dispatchEvent(new Event("input"));
    control.update(80, false);
    expect(control.slider!.value).toBe("60");
    expect(control.slider!.getAttribute("aria-valuetext")).toBe("60%");
    control.slider!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(control.send).toHaveBeenLastCalledWith("volume", 65);
    control.update(60, false);
    expect(control.slider!.value).toBe("65");
    control.update(65, false);
    expect(vi.getTimerCount()).toBe(0);
    control.update(40, false);
    expect(control.slider!.value).toBe("40");
  });

  it("protects pending values even when an earlier command is acknowledged", () => {
    const control = mount();
    for (const value of [10, 30]) {
      control.slider!.value = String(value);
      control.slider!.dispatchEvent(new Event("input"));
    }
    control.update(10, false);
    expect(control.slider!.value).toBe("30");
    vi.advanceTimersByTime(100);
    expect(control.send).toHaveBeenLastCalledWith("volume", 30);
    control.update(10, false);
    expect(control.slider!.value).toBe("30");
    control.update(30, false);
    control.update(45, false);
    expect(control.slider!.value).toBe("45");
  });

  it("reconciles the last received state one second after the latest local operation", () => {
    const control = mount();
    control.slider!.value = "60";
    control.slider!.dispatchEvent(new Event("input"));
    control.update(80, false);
    vi.advanceTimersByTime(900);
    control.slider!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    control.update(75, false);
    vi.advanceTimersByTime(999);
    expect(control.slider!.value).toBe("65");
    vi.advanceTimersByTime(1);
    expect(control.slider!.value).toBe("75");
    control.slider!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(control.send).toHaveBeenLastCalledWith("volume", 70);
  });

  it("reconciles an unchanged remote state without requiring another notification", () => {
    const control = mount();
    control.update(80, false);
    control.slider!.value = "60";
    control.slider!.dispatchEvent(new Event("input"));
    vi.advanceTimersByTime(999);
    expect(control.slider!.value).toBe("60");
    vi.advanceTimersByTime(1);
    expect(control.slider!.value).toBe("80");
  });

  it("synchronizes multiple surfaces from the same view and isolates pointer gestures", () => {
    const controls = [mount({ collapsible: true }), mount(), mount()];
    for (const control of controls) control.update(65, true);
    expect(controls.map(control => control.slider?.value)).toEqual(["65", "65", "65"]);
    const pointer = vi.fn();
    document.body.addEventListener("pointerdown", pointer);
    controls[0].slider!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(pointer).not.toHaveBeenCalled();
    document.body.removeEventListener("pointerdown", pointer);
    expect(volumeControlStyles).toContain(":focus-within");
    expect(volumeControlStyles).toContain("prefers-reduced-motion");
  });

  it("keeps the minimized speaker interactive without a slider", () => {
    const control = mount({ iconOnly: true });
    expect(control.slider).toBeNull();
    control.mute.click();
    expect(control.send).toHaveBeenCalledWith("mute");
  });
});
