// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPlaybackTarget } from "../src/panel/playback-target";

const sendMessage = vi.fn();
const notify = vi.fn();
let changed: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
beforeEach(() => {
  sendMessage.mockReset().mockResolvedValue({ ok: true });
  notify.mockReset();
  vi.stubGlobal("chrome", {
    runtime: { sendMessage },
    storage: {
      local: { get: vi.fn(async () => ({ settings: { playbackTarget: "tab" } })) },
      onChanged: { addListener: (listener: typeof changed) => { changed = listener; } },
    },
  });
  document.body.append(createPlaybackTarget(notify));
});
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

it("uses the saved choice and commits the same settings update as the popup", async () => {
  await flush();
  const buttons = document.querySelectorAll(".segmented button");
  expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
  (buttons[1] as HTMLButtonElement).click();
  expect((buttons[0] as HTMLButtonElement).disabled).toBe(true);
  await flush();
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ target: "background", type: "settings-update", settings: { playbackTarget: "panel" } });
  expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(buttons[1]);
});

it("keeps the committed choice on failure and reflects changes from other surfaces", async () => {
  await flush();
  sendMessage.mockResolvedValueOnce({ ok: false, error: "fixture save failure" });
  (document.querySelectorAll(".segmented button")[1] as HTMLButtonElement).click();
  await flush();
  expect(notify).not.toHaveBeenCalled();
  const alert = document.querySelector<HTMLElement>('[role="alert"]')!;
  expect(alert.hidden).toBe(false);
  expect(alert.textContent).toBe("fixture save failure");
  expect(document.querySelector('[aria-pressed="true"]')?.textContent).toBe("YouTube タブ");
  changed({ settings: { newValue: { playbackTarget: "panel" } } }, "local");
  expect(document.querySelector('[aria-pressed="true"]')?.textContent).toBe("サイドパネル");
  expect(alert.hidden).toBe(false);
  expect(alert.textContent).toBe("fixture save failure");
});

it.each(["rejected", "missing reply"])("shows a visible save error after %s and clears it on successful retry", async failure => {
  await flush();
  if (failure === "rejected") sendMessage.mockRejectedValueOnce(new Error("fixture storage error"));
  else sendMessage.mockResolvedValueOnce(undefined);
  const panel = document.querySelectorAll<HTMLButtonElement>(".segmented button")[1];
  panel.click();
  await flush();
  const alert = document.querySelector<HTMLElement>('[role="alert"]')!;
  expect(alert.hidden).toBe(false);
  expect(alert.textContent).toBe(failure === "rejected" ? "fixture storage error" : "応答がありませんでした。");
  expect(notify).not.toHaveBeenCalled();
  expect(panel.disabled).toBe(false);
  expect(panel.getAttribute("aria-pressed")).toBe("false");
  panel.click();
  await flush();
  expect(alert.hidden).toBe(true);
  expect(alert.textContent).toBe("");
  expect(panel.getAttribute("aria-pressed")).toBe("true");
});
