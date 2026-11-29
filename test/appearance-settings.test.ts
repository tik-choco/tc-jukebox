// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppearanceSettings } from "../src/dashboard/appearance-settings";
import { defaultSettings } from "../src/shared/storage";
import { answerDialog } from "./confirm-fixture";
import type { Settings } from "../src/shared/storage";

let container: HTMLDivElement;
const send = vi.fn().mockResolvedValue(true);
const custom = { id: "custom-example", name: "My theme", accent: "#ffff00", surface: "#808080" };
beforeEach(() => { container = document.createElement("div"); document.body.append(container); send.mockReset().mockResolvedValue(true); });
afterEach(() => { render(null, container); container.remove(); });
async function mount(settings: Settings = defaultSettings) {
  await act(async () => { render(h(AppearanceSettings, { settings, pending: false, send }), container); });
}
function button(text: string) {
  const result = [...container.querySelectorAll("button")].find(item => item.textContent === text);
  if (!result) throw new Error(`Missing button ${text}`);
  return result;
}
async function click(text: string) { await act(async () => { button(text).click(); }); }

it("changes theme independently of light/dark preference", async () => {
  await mount();
  await click("ネオン (Neon)");
  expect(send).toHaveBeenLastCalledWith({ type: "settings-update", settings: { theme: "neon" } }, expect.any(String));
  await click("ダーク");
  expect(send).toHaveBeenLastCalledWith({ type: "settings-update", settings: { appearance: "dark" } }, expect.any(String));
});

it("previews edits locally and applies a named generated theme only on save", async () => {
  await mount();
  await click("今のテーマをもとに作る");
  expect(send).not.toHaveBeenCalled();
  expect(container.querySelector(".theme-preview")?.getAttribute("style")).toContain("--color-on-surface");
  await click("保存して適用");
  const patch = send.mock.calls[0][0].settings;
  expect(patch.customThemes).toHaveLength(1);
  expect(patch.customThemes[0]).toMatchObject({ name: "カスタムテーマ", accent: "#52677d", surface: "#808080" });
  expect(patch.theme).toBe(patch.customThemes[0].id);
  expect(container.querySelector(".custom-theme-editor")).toBeNull();
});

it("duplicates a custom theme with a new identity and confirms removal", async () => {
  await mount({ ...defaultSettings, theme: custom.id, customThemes: [custom] });
  await click("複製");
  const copy = send.mock.calls[0][0].settings.customThemes[1];
  expect(copy.id).not.toBe(custom.id);
  expect(copy).toMatchObject({ name: "My theme のコピー", accent: custom.accent, surface: custom.surface });
  await click("削除");
  expect(send).toHaveBeenCalledTimes(1);
  await answerDialog(true);
  expect(send).toHaveBeenLastCalledWith({ type: "settings-update", settings: { customThemes: [custom], theme: "standard" } }, expect.any(String));
});

it("keeps edits and the active choice when a save fails", async () => {
  await mount();
  await click("今のテーマをもとに作る");
  send.mockResolvedValue(false);
  await click("保存して適用");
  expect(container.querySelector(".custom-theme-editor")).not.toBeNull();
  expect(button("標準 (Standard)").getAttribute("aria-pressed")).toBe("true");
});

it("limits creation and duplication to eight saved themes while allowing edits", async () => {
  const customThemes = Array.from({ length: 8 }, (_, index) => ({ ...custom, id: `custom-${index}` }));
  await mount({ ...defaultSettings, theme: customThemes[0].id, customThemes });
  expect(button("今のテーマをもとに作る").disabled).toBe(true);
  expect(button("複製").disabled).toBe(true);
  expect(button("編集").disabled).toBe(false);
});
