// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SlidingSelection } from "../src/dashboard/sliding-selection";

const motion = vi.hoisted(() => ({ enabled: true }));
vi.mock("../src/shared/motion", () => ({ isMotionEnabled: () => motion.enabled }));

let container: HTMLDivElement;
let change: (() => void) | undefined;
const cancel = vi.fn();
const animate = vi.fn(() => ({ cancel }));
let originalAnimate: PropertyDescriptor | undefined;

beforeEach(() => {
  motion.enabled = true;
  cancel.mockClear();
  animate.mockClear();
  originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: false,
    addEventListener: (_type: string, listener: () => void) => { change = listener; },
    removeEventListener: () => { change = undefined; },
  } as unknown as MediaQueryList);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const x = this.dataset.position === "second" ? 120 : 0;
    return { x, y: 0, left: x, right: x + 100, top: 0, bottom: 40, width: 100, height: 40, toJSON() {} };
  });
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  act(() => render(null, container));
  container.remove();
  if (originalAnimate) Object.defineProperty(HTMLElement.prototype, "animate", originalAnimate);
  else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  vi.restoreAllMocks();
});

function select(selected: string) {
  act(() => render(h("nav", {}, [
    h(SlidingSelection, { selected, selector: '[aria-selected="true"]' }),
    ...["first", "second"].map(name => h("button", { "data-position": name, "aria-selected": selected === name }, name)),
  ]), container));
}

it("moves the selection decoration without changing the selected tab's accessible state", () => {
  select("first");
  select("second");
  const mark = container.querySelector<HTMLElement>(".sliding-selection")!;
  expect(mark.style.transform).toBe("translate(120px, 37px) scaleX(100)");
  expect(mark.getAttribute("aria-hidden")).toBe("true");
  expect(container.querySelector('[aria-selected="true"]')?.textContent).toBe("second");
  expect(animate).toHaveBeenCalledTimes(1);
});

it("settles immediately when reduced motion is enabled and cancels running work on removal", () => {
  select("first");
  select("second");
  motion.enabled = false;
  change?.();
  expect(cancel).toHaveBeenCalled();
  animate.mockClear();
  select("first");
  expect(container.querySelector<HTMLElement>(".sliding-selection")!.style.transform).toBe("translate(0px, 37px) scaleX(100)");
  expect(animate).not.toHaveBeenCalled();
  act(() => render(null, container));
  expect(change).toBeUndefined();
});

it("moves a filled pill behind vertical navigation items", () => {
  const show = (selected: string) => act(() => render(h("nav", {}, [
    h(SlidingSelection, { selected, selector: '[aria-current="page"]', variant: "pill" }),
    ...["first", "second"].map(name => h("button", { "data-position": name, "aria-current": selected === name ? "page" : undefined }, name)),
  ]), container));
  show("first");
  expect(animate).not.toHaveBeenCalled();
  show("second");
  const mark = container.querySelector<HTMLElement>(".sliding-selection.pill")!;
  expect(mark.style.transform).toBe("translate(120px, 0px)");
  expect(mark.style.width).toBe("100px");
  expect(mark.style.height).toBe("40px");
  expect(mark.getAttribute("aria-hidden")).toBe("true");
  expect(animate).toHaveBeenCalledTimes(1);
});
