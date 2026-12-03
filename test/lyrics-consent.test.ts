// @vitest-environment happy-dom
import { createElement, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { LyricsSettings } from "../src/dashboard/lyrics-settings";
import { setLyricsEnabled } from "../src/shared/lyrics-consent";
import { LYRICS_ORIGIN } from "../src/shared/lyrics-types";

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });
function fixture(granted: boolean) {
  const request = vi.fn(async () => granted);
  const sendMessage = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("chrome", { permissions: { request }, runtime: { sendMessage } });
  return { request, sendMessage };
}
it.each([true, false])("confirms the complete disclosure and enables only with permission %s", async granted => {
  const f = fixture(granted);
  const result = setLyricsEnabled(true);
  const dialog = document.querySelector("dialog")!;
  for (const text of ["LRCLIB (lrclib.net)", "曲名・アーティスト名・アルバム名・長さ", "歌詞を表示するため",
    "ライブラリ・好み・再生履歴・名前・DID"]) expect(dialog.textContent).toContain(text);
  const section = (title: string) => Array.from(dialog.querySelectorAll("h3"))
    .find(heading => heading.textContent === title)?.nextElementSibling?.textContent;
  expect(section("送る内容")).toContain("クライアント識別のための拡張機能名・バージョン・プロジェクトの URL");
  expect(section("送らないもの")).toContain("リファラー・Cookie");
  expect(f.request).not.toHaveBeenCalled();
  const confirm = dialog.querySelectorAll<HTMLButtonElement>("button")[1];
  confirm.click();
  // The request starts directly inside the confirmation's click handler.
  expect(f.request).toHaveBeenCalledWith({ origins: [LYRICS_ORIGIN] });
  expect(await result).toBe(granted);
  if (granted) expect(f.sendMessage).toHaveBeenCalledWith({ target: "background", type: "lyrics-consent", enabled: true, confirmed: true });
  else expect(f.sendMessage).not.toHaveBeenCalled();
});

it("offers renewed consent in settings and waits for confirmation before enabling", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const request = vi.fn(async () => true);
  const sendMessage = vi.fn(async (message: { type: string }) => message.type === "lyrics-state"
    ? { enabled: false, needsReconfirmation: true } : { ok: true });
  const listener = { addListener: vi.fn(), removeListener: vi.fn() };
  vi.stubGlobal("chrome", { runtime: { sendMessage }, storage: { onChanged: listener }, permissions: { request } });
  try {
    await act(async () => render(createElement(LyricsSettings, {}), root));
    const toggle = root.querySelector<HTMLInputElement>('[role="switch"]')!;
    expect(toggle.checked).toBe(false);
    await vi.waitFor(() => expect(root.textContent).toContain("もう一度同意してください"));
    act(() => toggle.click());
    expect(sendMessage.mock.calls.map(([message]) => message.type)).toEqual(["lyrics-state"]);
    expect(request).not.toHaveBeenCalled();
    await act(async () => document.querySelectorAll<HTMLButtonElement>("dialog button")[1].click());
    expect(request).toHaveBeenCalledWith({ origins: [LYRICS_ORIGIN] });
    expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "lyrics-consent", enabled: true, confirmed: true });
    await vi.waitFor(() => expect(toggle.checked).toBe(true));
    expect(root.textContent).not.toContain("もう一度同意してください");
  } finally { act(() => render(null, root)); }
});
it.each([
  ["en-US", "Lyrics", "Show lyrics from LRCLIB", "turn the setting on and agree again", "Lyrics are off. You need to agree and allow access to LRCLIB."],
  ["zh-CN", "歌词", "显示 LRCLIB 歌词", "请开启此设置并再次同意", "歌词已关闭。需要你的同意以及连接 LRCLIB 的权限。"],
] as const)("shows the lyrics settings in %s", async (locale, heading, toggleLabel, reconfirm, declined) => {
  const root = document.createElement("div");
  document.body.append(root);
  const request = vi.fn(async () => true);
  const sendMessage = vi.fn(async (message: { type: string }) => message.type === "lyrics-state"
    ? { enabled: false, needsReconfirmation: true } : { ok: true });
  const listener = { addListener: vi.fn(), removeListener: vi.fn() };
  vi.stubGlobal("chrome", { runtime: { sendMessage }, storage: { onChanged: listener }, permissions: { request },
    i18n: { getUILanguage: () => locale } });
  try {
    await act(async () => render(createElement(LyricsSettings, {}), root));
    expect(root.querySelector("h2")!.textContent).toBe(heading);
    expect(root.querySelector("label")!.textContent).toBe(toggleLabel);
    await vi.waitFor(() => expect(root.textContent).toContain(reconfirm));
    act(() => root.querySelector<HTMLInputElement>('[role="switch"]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>("dialog button")!.click());
    await vi.waitFor(() => expect(root.querySelector('[role="status"]')?.textContent).toBe(declined));
    expect(request).not.toHaveBeenCalled();
    expect(root.textContent).not.toMatch(/[ぁ-んァ-ヶ]/);
  } finally { act(() => render(null, root)); }
});

it("does not request permission after cancel and disables without a new dialog", async () => {
  const f = fixture(true);
  const enabling = setLyricsEnabled(true);
  document.querySelector<HTMLButtonElement>("dialog button")!.click();
  expect(await enabling).toBe(false);
  expect(f.request).not.toHaveBeenCalled();
  expect(await setLyricsEnabled(false)).toBe(true);
  expect(document.querySelector("dialog")).toBeNull();
  expect(f.sendMessage).toHaveBeenCalledWith({ target: "background", type: "lyrics-consent", enabled: false });
});
