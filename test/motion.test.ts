// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { animateLike, bindSliderMotion, rubberBand, setOdometer, springValue } from "../src/shared/motion";

function media(matches = false): MediaQueryList {
  return Object.assign(new EventTarget(), { matches }) as MediaQueryList;
}

function changePreference(query: MediaQueryList, matches: boolean) {
  Object.assign(query, { matches });
  query.dispatchEvent(Object.assign(new Event("change"), { matches }));
}

function springClock(preference = media()) {
  let nextId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
    frames.set(++nextId, callback);
    return nextId;
  });
  const cancelAnimationFrame = vi.fn((id: number) => { frames.delete(id); });
  const view = {
    matchMedia: vi.fn(() => preference),
    performance: { now: () => 0 },
    requestAnimationFrame,
    cancelAnimationFrame,
  } as unknown as Window;
  function advance(ms: number) {
    for (const [id, callback] of [...frames]) {
      frames.delete(id);
      callback(ms);
    }
  }
  return { view, requestAnimationFrame, cancelAnimationFrame, advance };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("motion springs", () => {
  it("leaves in-range values alone and limits symmetric overshoot", () => {
    expect(rubberBand(50, 0, 100)).toBe(50);
    expect(rubberBand(100, 0, 100)).toBe(100);
    expect(rubberBand(110, 0, 100, 10)).toBeCloseTo(102.5926);
    expect(rubberBand(-10, 0, 100, 10)).toBeCloseTo(-2.5926);
    expect(rubberBand(10_000, 0, 100, 10)).toBeLessThan(110);
    expect(rubberBand(-10, 0, 100, 0)).toBe(0);
  });

  it("sets the final value without scheduling a frame in reduced motion", () => {
    const clock = springClock(media(true));
    const paint = vi.fn();
    const spring = springValue([0], paint, { view: clock.view });
    spring.to([100], [80]);
    expect(clock.view.matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
    expect(spring.value).toEqual([100]);
    expect(paint).toHaveBeenCalledExactlyOnceWith([100]);
    expect(clock.requestAnimationFrame).not.toHaveBeenCalled();
  });

  it("cancels the current frame and snaps when reduced motion turns on", () => {
    const preference = media();
    const clock = springClock(preference);
    const paint = vi.fn();
    const spring = springValue([0], paint, { view: clock.view });
    spring.to([100]);
    clock.advance(36);
    expect(spring.value[0]).toBeGreaterThan(0);
    expect(spring.value[0]).toBeLessThan(100);
    changePreference(preference, true);
    expect(clock.cancelAnimationFrame).toHaveBeenLastCalledWith(2);
    expect(paint).toHaveBeenLastCalledWith([100]);
    clock.advance(500);
    expect(paint).toHaveBeenCalledTimes(2);
  });

  it("stops without repainting, retargets from the last position and stops on detach", () => {
    const clock = springClock();
    const element = document.body.appendChild(document.createElement("span"));
    const paint = vi.fn();
    const spring = springValue([0], paint, { view: clock.view, element });
    spring.to([80]);
    clock.advance(25);
    const last = spring.value;
    spring.stop();
    expect(clock.cancelAnimationFrame).toHaveBeenLastCalledWith(2);
    clock.advance(45);
    expect(paint).toHaveBeenCalledTimes(1);
    spring.to([30], [15]);
    clock.advance(0);
    expect(spring.value).toEqual(last);
    element.remove();
    clock.advance(80);
    expect(paint).toHaveBeenCalledTimes(2);
    expect(clock.requestAnimationFrame).toHaveBeenCalledTimes(4);
  });
});

describe("motion feedback", () => {
  function mockAnimations() {
    const finish: (() => void)[] = [];
    const animate = vi.fn(() => {
      let finishAnimation!: () => void;
      const finished = new Promise<void>(resolve => { finishAnimation = resolve; });
      finish.push(finishAnimation);
      return { finished, cancel: finishAnimation };
    });
    vi.spyOn(Element.prototype, "animate").mockImplementation(animate as unknown as Element["animate"]);
    return { animate, finish: () => { for (const end of finish) end(); } };
  }

  it("keeps only the final count accessible throughout a digit change", () => {
    const animation = mockAnimations();
    const count = document.body.appendChild(document.createElement("span"));
    setOdometer(count, 19, value => value + " 件");
    setOdometer(count, 20, value => value + " 件");
    expect(count.textContent).toBe("20 件");
    expect(count.querySelector(".motion-count-value")?.textContent).toBe("20 件");
    const display = count.querySelector(".motion-count-display");
    expect(display?.getAttribute("aria-hidden")).toBe("true");
    expect(display?.querySelectorAll(".motion-count-old")).toHaveLength(2);
    expect(animation.animate).toHaveBeenCalledTimes(4);
    animation.finish();
  });

  it("removes the burst on unlike and omits decorative effects in forced colors", () => {
    const animation = mockAnimations();
    const button = document.body.appendChild(document.createElement("button"));
    const preference = media();
    vi.spyOn(window, "matchMedia").mockImplementation(query => query.includes("forced-colors") ? preference : media());
    animateLike(button, true);
    expect(button.querySelector(".motion-like-effect")?.getAttribute("aria-hidden")).toBe("true");
    expect(button.querySelectorAll(".motion-like-ring")).toHaveLength(1);
    expect(button.querySelectorAll(".motion-like-particle")).toHaveLength(7);
    animateLike(button, false);
    expect(button.querySelector(".motion-like-effect")).toBeNull();
    changePreference(preference, true);
    animateLike(button, true);
    expect(button.querySelector(".motion-like-effect")).toBeNull();
    animation.finish();
  });

  it("leaves slider aria and value unchanged when pressed beyond an edge", () => {
    const preference = media();
    vi.spyOn(window, "matchMedia").mockReturnValue(preference);
    const slider = document.body.appendChild(document.createElement("input"));
    slider.type = "range";
    slider.value = "100";
    slider.setAttribute("aria-valuetext", "100%");
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 20));
    const destroy = bindSliderMotion(slider);
    try {
      const event = new PointerEvent("pointerdown", { pointerId: 1, isPrimary: true, clientX: 99, cancelable: true });
      slider.dispatchEvent(event);
      window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 135 }));
      expect(parseFloat(slider.style.getPropertyValue("--motion-thumb-offset"))).toBeGreaterThan(0);
      expect(event.defaultPrevented).toBe(false);
      expect(slider.value).toBe("100");
      expect(slider.getAttribute("aria-valuetext")).toBe("100%");
      changePreference(preference, true);
      expect(slider.style.getPropertyValue("--motion-thumb-offset")).toBe("");
      expect(slider.style.getPropertyValue("--motion-thumb-scale")).toBe("");
    } finally {
      destroy();
    }
  });
});
