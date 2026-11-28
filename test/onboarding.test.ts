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
  expect(switches).toHaveLength(2);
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

it("requests all-site permissions from the save gesture", async () => {
  await mount();
  await choose("受け取るだけ");
  await choose("すべてのサイトにミニプレーヤーを表示");
  expect(request).not.toHaveBeenCalled();
  await submit();
  expect(request).toHaveBeenCalledWith({ origins: ["<all_urls>"] });
  expect(send.mock.calls[0][0]).toMatchObject({ allSites: true });
});

it("keeps allSites false and explains a rejected permission request", async () => {
  request.mockResolvedValue(false);
  await mount();
  await choose("使わない");
  await choose("すべてのサイトにミニプレーヤーを表示");
  await submit();
  expect(input("すべてのサイトにミニプレーヤーを表示").checked).toBe(false);
  expect(container.querySelector('[role="status"]')?.textContent).toContain("許可されなかった");
  expect(send).not.toHaveBeenCalled();
  await submit();
  expect(send.mock.calls[0][0]).toMatchObject({ allSites: false });
});

it("saves revocation without requesting additional host access", async () => {
  await mount({ version: 1, decidedAt: 1, global: "share", autoImport: true, allSites: true });
  await choose("使わない");
  await choose("聴いた曲を自動で取り込む");
  await choose("すべてのサイトにミニプレーヤーを表示");
  await submit();
  expect(request).not.toHaveBeenCalled();
  expect(send.mock.calls[0][0]).toEqual({ type: "consent-update", global: "off", autoImport: false, allSites: false });
});

it("discloses GLOBAL identifiability, IP addresses and metadata destinations", async () => {
  await mount();
  for (const text of ["好みのベクトルと座標", "表示名・DID・再生履歴・日時・閲覧中のページ", "個人の特徴", "IP アドレス", "接続 ID", "Media Session", "累計 30 秒", "iTunes / MusicBrainz / YouTube 検索"]) {
    expect(container.textContent).toContain(text);
  }
  expect(container.querySelector("a")?.getAttribute("href")).toBe("https://github.com/tik-choco/tc-jukebox/blob/develop/PRIVACY.md");
});
