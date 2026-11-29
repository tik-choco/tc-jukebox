// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppearanceSettings } from "../src/dashboard/appearance-settings";
import { defaultSettings } from "../src/shared/storage";
import { THEME_PRESETS } from "../src/shared/theme-colors";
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
function radio(id: string) {
  const result = container.querySelector<HTMLInputElement>(`input[name="appearance-theme"][value="${id}"]`);
  if (!result) throw new Error(`Missing theme radio ${id}`);
  return result;
}

it("changes theme independently of light/dark preference", async () => {
  await mount();
  await act(async () => { radio("neon").click(); });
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
  expect(patch.customThemes[0]).toMatchObject({ name: "カスタムテーマ", accent: "#2563eb", surface: "#f6f6f7" });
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
  expect(radio("standard").checked).toBe(true);
});

it("offers every preset and saved theme with both appearance swatches", async () => {
  await mount({ ...defaultSettings, customThemes: [custom] });
  expect(container.querySelectorAll('input[name="appearance-theme"]')).toHaveLength(THEME_PRESETS.length + 1);
  for (const theme of THEME_PRESETS) {
    const choice = radio(theme.id).closest("label")!;
    expect(choice.querySelectorAll(".theme-swatch-row")).toHaveLength(2);
    expect(choice.querySelectorAll(".theme-swatch-colors > span")).toHaveLength(8);
  }
  await act(async () => { radio(custom.id).click(); });
  expect(send).toHaveBeenLastCalledWith({ type: "settings-update", settings: { theme: custom.id } }, expect.any(String));
  expect(button("編集")).toBeDefined();
});

it.each(THEME_PRESETS)("creates a custom theme from $id", async theme => {
  await mount({ ...defaultSettings, theme: theme.id });
  await click("今のテーマをもとに作る");
  expect([...container.querySelectorAll<HTMLInputElement>('input[type="color"]')].map(input => input.value))
    .toEqual([theme.seed.accent.toLowerCase(), theme.seed.surface.toLowerCase()]);
});

it("moves and wraps radio selection with arrow keys and retains focus during saving", async () => {
  await mount();
  radio("standard").focus();
  await act(async () => { radio("standard").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
  expect(radio("neon").checked).toBe(true);
  expect(document.activeElement).toBe(radio("neon"));
  await act(async () => { radio("neon").dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true })); });
  const last = THEME_PRESETS.at(-1)!;
  await act(async () => { radio("standard").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })); });
  expect(radio(last.id).checked).toBe(true);
  expect(document.activeElement).toBe(radio(last.id));

  let finish: (saved: boolean) => void = () => undefined;
  send.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
  await act(async () => { radio(last.id).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
  expect(document.activeElement).toBe(radio("standard"));
  expect(radio("standard").disabled).toBe(false);
  expect(radio("standard").getAttribute("aria-disabled")).toBe("true");
  await act(async () => { render(h(AppearanceSettings, { settings: defaultSettings, pending: true, send }), container); });
  expect(document.activeElement).toBe(radio("standard"));
  expect(radio("standard").disabled).toBe(false);
  const calls = send.mock.calls.length;
  await act(async () => { radio("standard").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
  expect(send).toHaveBeenCalledTimes(calls);
  await act(async () => { finish(false); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(radio(last.id).checked).toBe(true);
  expect(document.activeElement).toBe(radio("standard"));
  expect(radio("standard").getAttribute("aria-disabled")).toBe("true");
  await act(async () => { render(h(AppearanceSettings, { settings: defaultSettings, pending: false, send }), container); });
  expect(radio("standard").getAttribute("aria-disabled")).toBe("false");
});

it("limits creation and duplication to eight saved themes while allowing edits", async () => {
  const customThemes = Array.from({ length: 8 }, (_, index) => ({ ...custom, id: `custom-${index}` }));
  await mount({ ...defaultSettings, theme: customThemes[0].id, customThemes });
  expect(button("今のテーマをもとに作る").disabled).toBe(true);
  expect(button("複製").disabled).toBe(true);
  expect(button("編集").disabled).toBe(false);
});
