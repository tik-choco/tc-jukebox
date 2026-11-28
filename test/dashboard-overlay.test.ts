// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";

let container: HTMLDivElement;
let data: Partial<LocalData>;
let act: typeof import("preact/test-utils")["act"];
let render: typeof import("preact")["render"];
let storageChanged: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
const sendMessage = vi.fn();
const openPanel = vi.fn();

beforeEach(async () => {
  vi.resetModules();
  ({ act } = await import("preact/test-utils"));
  ({ render } = await import("preact"));
  location.href = "http://localhost/dashboard.html";
  container = document.createElement("div");
  container.id = "app";
  document.body.append(container);
  data = { settings: { ...defaultSettings, overlayHiddenSites: ["first.example.test", "second.example.test"] } };
  sendMessage.mockReset().mockResolvedValue({ ok: true, models: [] });
  openPanel.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("chrome", {
    runtime: { id: "dummy-extension", sendMessage },
    windows: { getCurrent: vi.fn(async () => ({ id: 12 })) },
    sidePanel: { open: openPanel },
    identity: { getRedirectURL: () => "https://dummy-extension.example.test/spotify" },
    storage: {
      local: { get: async () => structuredClone(data) },
      onChanged: {
        addListener: (listener: typeof storageChanged) => { storageChanged = listener; },
        removeListener: vi.fn(),
      },
    },
  });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => undefined);
});

afterEach(() => {
  render(null, container);
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(hash = "#settings-overlay"): Promise<void> {
  history.replaceState(null, "", `/dashboard.html${hash}`);
  await act(async () => { await import("../src/dashboard/main"); });
  await act(async () => { await Promise.resolve(); });
}

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(node => node.textContent === text);
  if (!found) throw new Error(`Button missing ${text}`);
  return found;
}

async function click(text: string): Promise<void> {
  await act(async () => { button(text).click(); });
}

async function replaceSites(hosts: string[]): Promise<void> {
  data.settings = { ...data.settings!, overlayHiddenSites: hosts };
  await act(async () => { storageChanged({ settings: { newValue: data.settings } }, "local"); });
}

it("opens the side panel directly during the dashboard click without starting a second queue", async () => {
  await mount();
  button("サイドパネルで再生").click();
  expect(openPanel).toHaveBeenCalledWith({ windowId: 12 });
  expect(sendMessage.mock.calls.some(([message]) => message.type === "play")).toBe(false);
  await act(async () => { await Promise.resolve(); });
});

it("shows a recoverable error when side panel opening is rejected", async () => {
  openPanel.mockRejectedValue(new Error("gesture expired"));
  await mount();
  await click("サイドパネルで再生");
  expect(container.querySelector('[role="status"]')?.textContent).toContain("もう一度ボタンを押してください");
});

it("lists each hidden site with a re-show button", async () => {
  await mount();
  const sites = [...container.querySelectorAll(".overlay-hidden-sites li")];
  expect(sites.map(site => site.querySelector("span")?.textContent)).toEqual(["first.example.test", "second.example.test"]);
  expect(sites.every(site => site.querySelector("button")?.textContent === "再表示")).toBe(true);
});

it("requests re-show for the selected site", async () => {
  await mount();
  await click("再表示");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "overlay-unhide", scope: "site", host: "first.example.test" });
});

it("can hide a normalized site from dashboard settings", async () => {
  await mount();
  const input = container.querySelector<HTMLInputElement>('input[placeholder="example.com"]')!;
  await act(async () => {
    input.value = "NEW.EXAMPLE.TEST";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("このサイトでは表示しない");
  await act(async () => { await Promise.resolve(); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "overlay-hide", scope: "site", host: "new.example.test" });
  expect(input.value).toBe("");
});

it("disables site hiding for invalid input and already hidden sites", async () => {
  await mount();
  const input = container.querySelector<HTMLInputElement>('input[placeholder="example.com"]')!;
  for (const value of ["", "https://new.example.test/path", "first.example.test"]) {
    await act(async () => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("このサイトでは表示しない").disabled).toBe(true);
  }
  expect(sendMessage.mock.calls.some(([message]) => message.type === "overlay-hide")).toBe(false);
});

it("removes a restored site from the list when storage changes", async () => {
  await mount();
  await replaceSites(["second.example.test"]);
  expect([...container.querySelectorAll(".overlay-hidden-sites span")].map(node => node.textContent)).toEqual(["second.example.test"]);
});

it("preserves an unsaved basic setting when the hidden site list changes", async () => {
  await mount();
  const input = container.querySelector<HTMLInputElement>('input[maxlength="80"]')!;
  await act(async () => {
    input.value = "編集中の名前";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await replaceSites([]);
  expect(input.value).toBe("編集中の名前");
  await click("設定を保存");
  const request = sendMessage.mock.calls.map(([message]) => message).find(message => message.type === "settings-update");
  expect(request.settings.displayName).toBe("編集中の名前");
  expect(request.settings).not.toHaveProperty("overlayHiddenSites");
});

it.each([
  ["shareByDefault", "新しく追加する曲を匿名で共有する"],
  ["autoImport", "聴いた曲を自動で取り込む"],
  ["overlayEnabled", "ミニプレーヤーを表示する"],
] as const)("immediately saves the %s toggle without submitting stale settings", async (key, label) => {
  await mount();
  const input = [...container.querySelectorAll("label")].find(node => node.textContent?.includes(label))!.querySelector<HTMLInputElement>("input")!;
  await act(async () => { input.click(); });
  await act(async () => { await Promise.resolve(); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "settings-update", settings: { [key]: false } });
  expect(input.checked).toBe(false);
});

it("reflects popup preference changes while preserving an unsaved name and excluding quick settings from form saves", async () => {
  await mount();
  const name = container.querySelector<HTMLInputElement>('input[maxlength="80"]')!;
  await act(async () => {
    name.value = "編集中の名前";
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  data.settings = { ...data.settings!, shareByDefault: false, autoImport: false, overlayEnabled: false, inPagePlayback: "on", aiTaggingEnabled: false };
  await act(async () => { storageChanged({ settings: { newValue: data.settings } }, "local"); });
  await act(async () => { await Promise.resolve(); });
  expect(name.value).toBe("編集中の名前");
  for (const label of ["新しく追加する曲を匿名で共有する", "聴いた曲を自動で取り込む", "ミニプレーヤーを表示する"]) {
    const input = [...container.querySelectorAll("label")].find(node => node.textContent?.includes(label))!.querySelector<HTMLInputElement>("input")!;
    expect(input.checked).toBe(false);
  }
  expect(container.querySelector<HTMLInputElement>("#in-page-playback")!.checked).toBe(true);
  await click("設定を保存");
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "settings-update", settings: {
    displayName: "編集中の名前", spotifyClientId: "", openPlayerInForeground: true,
  } });
});

it("opens settings and focuses the global overlay checkbox from its route", async () => {
  await mount();
  expect(container.querySelector("h1")?.textContent).toBe("設定");
  const setting = container.querySelector("#overlay-enabled")!;
  expect(setting.classList.contains("overlay-highlight")).toBe(true);
  expect(document.activeElement).toBe(setting.querySelector("input"));
});

it("opens settings and focuses the matching hidden site's re-show button", async () => {
  await mount("#settings-overlay-site=second.example.test");
  const row = container.querySelector(".overlay-hidden-sites .overlay-highlight")!;
  expect(row.querySelector("span")?.textContent).toBe("second.example.test");
  expect(document.activeElement).toBe(row.querySelector("button"));
});

it("returns an existing dashboard to the same settings route after navigation", async () => {
  await mount("#settings-overlay-site=first.example.test");
  expect(location.hash).toBe("");
  await click("ライブラリ");
  expect(container.querySelector("h1")?.textContent).toBe("ライブラリ");
  await act(async () => {
    location.hash = "#settings-overlay-site=first.example.test";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(container.querySelector("h1")?.textContent).toBe("設定");
  const row = container.querySelector(".overlay-hidden-sites .overlay-highlight");
  expect(row?.querySelector("span")?.textContent).toBe("first.example.test");
  expect(document.activeElement).toBe(row?.querySelector("button"));
});
it("shows a shortened public DID and labels the friend name and anonymous sharing setting", async () => {
  data.did = "did:key:dummy-public-identity-for-dashboard-test";
  await mount();
  expect(container.textContent).toContain("フレンドに表示する名前");
  expect(container.textContent).toContain("新しく追加する曲を匿名で共有する");
  expect(container.textContent).toContain(`${data.did.slice(0, 18)}…${data.did.slice(-8)}`);
  expect(container.textContent).not.toContain(data.did);
});

it("requires Shadow DOM consent for enabling page playback and saves both toggle directions", async () => {
  await mount();
  // happy-dom の click() は isTrusted=false なので、利用者の本物のクリックとして扱う
  vi.spyOn((await import("../src/shared/in-page-consent")).consentInput, "isTrusted").mockReturnValue(true);
  const toggle = container.querySelector<HTMLInputElement>("#in-page-playback")!;
  expect(toggle.checked).toBe(false);
  expect(container.textContent).toContain("サイドパネルで再生すれば伝わりません。");
  await act(async () => { toggle.click(); });
  const consentRoot = [...container.querySelectorAll("div")].find(node => node.shadowRoot)?.shadowRoot;
  expect(consentRoot?.querySelector('[role="dialog"]')).not.toBeNull();
  expect(toggle.checked).toBe(false);
  expect(sendMessage.mock.calls.some(([message]) => message.settings?.inPagePlayback === "on")).toBe(false);
  await act(async () => { consentRoot!.querySelector<HTMLButtonElement>("button")!.click(); });
  expect(toggle.checked).toBe(false);
  expect(sendMessage.mock.calls.some(([message]) => message.settings?.inPagePlayback === "on")).toBe(false);
  await act(async () => { toggle.click(); });
  await act(async () => { consentRoot!.querySelector<HTMLButtonElement>("button:last-child")!.click(); });
  await act(async () => { await Promise.resolve(); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "settings-update", settings: { inPagePlayback: "on" } });
  expect(toggle.checked).toBe(true);
  await act(async () => { toggle.click(); });
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "settings-update", settings: { inPagePlayback: "off" } });
  await act(async () => { await Promise.resolve(); });
  expect(toggle.checked).toBe(false);
  expect(consentRoot!.querySelector('[role="dialog"]')).toBeNull();
});
