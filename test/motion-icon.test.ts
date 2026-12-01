// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { Heart, Pause, Play } from "lucide";
import { MotionIcon, useCopyFeedback } from "../src/shared/motion-icon";
import { animateIcon, animateLike } from "../src/shared/motion";

vi.mock("../src/shared/motion", () => ({ animateIcon: vi.fn(), animateLike: vi.fn() }));

let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  render(null, container);
  container.remove();
  vi.clearAllMocks();
});
async function playback(playing: boolean) {
  await act(async () => {
    render(createElement("button", { "aria-label": playing ? "一時停止" : "再生", "aria-pressed": playing },
      createElement(MotionIcon, { icon: playing ? Pause : Play })), container);
  });
}

it("exposes the final playback action while the changed icon animates once", async () => {
  await playback(false);
  expect(animateIcon).not.toHaveBeenCalled();
  await playback(true);
  expect(container.querySelector("button")?.getAttribute("aria-label")).toBe("一時停止");
  expect(container.querySelector("button")?.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  expect(animateIcon).toHaveBeenCalledOnce();
  await playback(true);
  expect(animateIcon).toHaveBeenCalledOnce();
});

it("bursts only when the displayed track changes like state, with final aria immediately", async () => {
  const like = async (identity: string, liked: boolean) => {
    await act(async () => {
      render(createElement("button", { "aria-label": "いいね", "aria-pressed": liked },
        createElement(MotionIcon, { icon: Heart, filled: liked, like: true, identity })), container);
    });
  };
  await like("first", false);
  expect(animateLike).not.toHaveBeenCalled();
  await like("first", true);
  expect(container.querySelector("button")?.getAttribute("aria-pressed")).toBe("true");
  expect(animateLike).toHaveBeenLastCalledWith(container.querySelector("button"), true);
  await like("first", true);
  expect(animateLike).toHaveBeenCalledOnce();
  await like("second", false);
  expect(animateLike).toHaveBeenCalledOnce();
  await like("second", true);
  await like("second", false);
  expect(animateLike).toHaveBeenLastCalledWith(container.querySelector("button"), false);
});

it("keeps the copy label while the success icon appears and returns", async () => {
  vi.useFakeTimers();
  try {
    function CopyControl() {
      const feedback = useCopyFeedback();
      return createElement("button", { onClick: feedback.show }, createElement(MotionIcon, { icon: feedback.icon }), "コピー");
    }
    await act(async () => render(createElement(CopyControl, {}), container));
    const button = container.querySelector("button")!;
    const original = button.querySelector("svg")?.outerHTML;
    await act(async () => button.click());
    expect(button.textContent).toBe("コピー");
    expect(animateIcon).toHaveBeenCalledOnce();
    expect(button.querySelector("svg")?.outerHTML).not.toBe(original);
    expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    await act(async () => { vi.advanceTimersByTime(1600); });
    expect(button.textContent).toBe("コピー");
    expect(button.querySelector("svg")?.outerHTML).toBe(original);
    expect(animateIcon).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
