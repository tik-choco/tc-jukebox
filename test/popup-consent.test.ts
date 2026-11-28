// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { popupFixture } from "./popup-fixture";

let popup: Awaited<ReturnType<typeof popupFixture>>;
beforeEach(async () => { popup = await popupFixture(); });
afterEach(() => popup.cleanup());

const consentRoot = () => [...popup.container.querySelectorAll("div")].find(node => node.shadowRoot)?.shadowRoot;

it("rejects synthetic consent, then accepts a trusted confirmation and saves off immediately", async () => {
  await popup.mount();
  await popup.toggle("ページ内で再生");
  const root = consentRoot()!;
  expect(root.textContent).toContain("サイドパネルで再生すれば伝わりません。");
  expect(popup.checkbox("ページ内で再生").checked).toBe(false);
  await popup.act(async () => { root.querySelector<HTMLButtonElement>("button:last-child")!.click(); });
  expect(popup.sendMessage.mock.calls.some(([message]) => message.settings?.inPagePlayback === "on")).toBe(false);
  expect(root.querySelector('[role="dialog"]')).not.toBeNull();
  vi.spyOn((await import("../src/shared/in-page-consent")).consentInput, "isTrusted").mockReturnValue(true);
  await popup.act(async () => { root.querySelector<HTMLButtonElement>("button:last-child")!.click(); });
  await popup.flush();
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "settings-update", settings: { inPagePlayback: "on" } });
  expect(popup.checkbox("ページ内で再生").checked).toBe(true);
  await popup.toggle("ページ内で再生");
  expect(popup.sendMessage).toHaveBeenCalledWith({ target: "background", type: "settings-update", settings: { inPagePlayback: "off" } });
  expect(popup.checkbox("ページ内で再生").checked).toBe(false);
});

it("cancels with Escape without persisting consent and restores focus", async () => {
  await popup.mount();
  const toggle = popup.checkbox("ページ内で再生");
  toggle.focus();
  await popup.toggle("ページ内で再生");
  const root = consentRoot()!;
  await popup.act(async () => { root.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(root.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(toggle);
  expect(popup.sendMessage.mock.calls.some(([message]) => message.settings?.inPagePlayback === "on")).toBe(false);
});
