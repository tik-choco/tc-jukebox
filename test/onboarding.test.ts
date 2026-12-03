// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { ConsentPanel } from "../src/dashboard/onboarding";
import type { Consent } from "../src/shared/consent";

let container: HTMLDivElement;
const send = vi.fn(async (_request: { type: string; global: string; autoImport: boolean; allSites: boolean; shareLibrary?: string }, _success?: string) => true);
const request = vi.fn(async () => true);

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  send.mockClear();
  request.mockReset().mockResolvedValue(true);
  vi.stubGlobal("chrome", { permissions: { request } });
});
afterEach(() => { render(null, container); container.remove(); vi.unstubAllGlobals(); });

async function mount(consent?: Consent) {
  await act(async () => { render(h(ConsentPanel, { consent, pending: false, send }), container); });
}
function button() { return container.querySelector<HTMLButtonElement>('button[type="submit"]')!; }
function input(label: string) {
  return [...container.querySelectorAll("label")].find(node => node.textContent?.includes(label))!.querySelector<HTMLInputElement>("input")!;
}
async function choose(label: string) { await act(async () => { input(label).click(); }); }
async function submit() { await act(async () => { button().click(); }); }

it("requires an explicit GLOBAL choice and starts with optional features off", async () => {
  await mount();
  expect([...container.querySelectorAll<HTMLInputElement>("input")].every(node => !node.checked)).toBe(true);
  expect(button().disabled).toBe(true);
  await submit();
  expect(send).not.toHaveBeenCalled();
  await choose("使わない");
  expect(button().disabled).toBe(false);
  await submit();
  expect(send).toHaveBeenCalledWith({ type: "consent-update", global: "off", autoImport: false, allSites: false }, expect.any(String));
});

it("exposes each optional setting as a labeled switch with its checked state", async () => {
  await mount();
  const switches = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"][role="switch"]')];
  expect(switches).toHaveLength(1);
  for (const toggle of switches) {
    expect(toggle.labels?.[0]?.textContent).toBeTruthy();
    expect(toggle.checked).toBe(false);
    await act(async () => { toggle.click(); });
    expect(toggle.checked).toBe(true);
  }
  expect(container.querySelectorAll('input[type="radio"][role="switch"]')).toHaveLength(0);
});

it("requires the library sharing choice before enabling share", async () => {
  await mount();
  await choose("匿名で共有");
  expect(container.textContent).toContain("ライブラリの曲も共有しますか");
  expect(button().disabled).toBe(true);
  await choose("すべて共有");
  await submit();
  expect(send).toHaveBeenCalledWith({ type: "consent-update", global: "share", autoImport: false, allSites: false, shareLibrary: "all" }, expect.any(String));
});

it("allows choosing per-track sharing and receive without a bulk share", async () => {
  await mount();
  await choose("匿名で共有");
  await choose("選んで共有");
  await submit();
  expect(send.mock.calls[0][0]).toMatchObject({ shareLibrary: "selected" });
  await choose("受け取るだけ");
  await submit();
  expect(send.mock.calls[1][0]).toEqual({ type: "consent-update", global: "receive", autoImport: false, allSites: false });
});

it("keeps legacy consent choices without requesting unrestricted access", async () => {
  await mount({ version: 1, decidedAt: 1, global: "share", autoImport: true, allSites: true });
  await submit();
  expect(request).not.toHaveBeenCalled();
  expect(send.mock.calls[0][0]).toEqual({ type: "consent-update", global: "share", autoImport: true, allSites: false });
});

it("discloses GLOBAL identifiability, IP addresses and metadata destinations", async () => {
  await mount();
  for (const text of ["好みのベクトルと座標", "表示名・DID・再生履歴・日時・閲覧中のページ", "個人の特徴", "IP アドレス", "接続 ID", "Media Session", "累計 30 秒", "iTunes / MusicBrainz / YouTube 検索"]) {
    expect(container.textContent).toContain(text);
  }
  expect(container.querySelector("a")?.getAttribute("href")).toBe("https://github.com/tik-choco/tc-jukebox/blob/develop/PRIVACY.md");
});

it.each([
  {
    language: "en", title: "Getting started", off: "Off", receive: "Receive only",
    share: "Share anonymously", autoImport: "Automatically import tracks you listen to",
    chooseGlobal: "Choose how to use GLOBAL.", chooseLibrary: "Choose how to share your library.",
    libraryHeading: "Share tracks from your library too?", libraryAll: "Share all tracks",
    privacy: "Privacy policy", start: "Get started", saved: "Consent preferences saved.",
  },
  {
    language: "zh_CN", title: "开始使用", off: "关闭", receive: "仅接收",
    share: "匿名分享", autoImport: "自动导入听过的歌曲",
    chooseGlobal: "请选择 GLOBAL 的使用方式。", chooseLibrary: "请选择音乐库的分享方式。",
    libraryHeading: "也要分享音乐库中的歌曲吗？", libraryAll: "分享所有歌曲",
    privacy: "隐私政策", start: "开始", saved: "已保存同意设置。",
  },
])("renders onboarding in $language", async ({ language, title, off, receive, share, autoImport, chooseGlobal, chooseLibrary, libraryHeading, libraryAll, privacy, start, saved }) => {
  vi.stubGlobal("chrome", { i18n: { getUILanguage: () => language } });
  await mount();
  expect(container.querySelector("h2")?.textContent).toBe(title);
  expect(container.querySelector("a")?.textContent).toBe(privacy);
  expect(button().textContent).toBe(start);
  expect(container.textContent).toContain(chooseGlobal);
  for (const label of [off, receive, share, autoImport]) expect(input(label)).toBeTruthy();
  const initialText = container.textContent;
  await choose(share);
  expect(container.textContent).toContain(libraryHeading);
  expect(container.textContent).toContain(chooseLibrary);
  expect(initialText + container.textContent).not.toMatch(/[\p{Script=Hiragana}\p{Script=Katakana}]/u);
  await choose(libraryAll);
  await submit();
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ global: "share", shareLibrary: "all" }), saved);
});
