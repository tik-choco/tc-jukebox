// @vitest-environment happy-dom
import { act } from "preact/test-utils";
import { mountDashboard } from "../src/dashboard/app";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultSettings } from "../src/shared/storage";
import type { LocalData } from "../src/shared/storage";

let container: HTMLDivElement;
let data: Partial<LocalData>;
let unmount: (() => void) | undefined;
let storageChanged: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
const sendMessage = vi.fn();
const openPanel = vi.fn();

beforeEach(() => {
  container = document.createElement("div");
  container.id = "app";
  document.body.append(container);
  data = { consent: { version: 1, decidedAt: 1, global: "share", autoImport: true, allSites: false }, settings: { ...defaultSettings, shareByDefault: true, overlayHiddenSites: ["first.example.test", "second.example.test"] } };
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

afterEach(async () => {
  await act(() => unmount?.());
  unmount = undefined;
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(hash = "#settings-overlay"): Promise<void> {
  history.replaceState(null, "", `/dashboard.html${hash}`);
  await act(async () => { unmount = await mountDashboard(container); });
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

function settingsTabs(): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>('[role="tablist"][aria-label="設定"] > [role="tab"]')];
}

function selectedSettingsPanel(): HTMLElement {
  const selected = settingsTabs().find(tab => tab.getAttribute("aria-selected") === "true");
  if (!selected) throw new Error("Selected settings tab missing");
  return document.getElementById(selected.getAttribute("aria-controls")!)!;
}

it("opens seven settings tabs with one selected and associated panel", async () => {
  await mount("#settings/general");
  const tabs = settingsTabs();
  expect(tabs.map(tab => tab.textContent)).toEqual(["一般", "外観", "プライバシー", "連携", "AI", "バックアップ", "詳細"]);
  expect(tabs.filter(tab => tab.tabIndex === 0)).toEqual([tabs[0]]);
  expect(tabs.filter(tab => tab.getAttribute("aria-selected") === "true")).toEqual([tabs[0]]);
  for (const tab of tabs) {
    const panel = document.getElementById(tab.getAttribute("aria-controls")!);
    expect(panel?.getAttribute("role")).toBe("tabpanel");
    expect(panel?.getAttribute("aria-labelledby")).toBe(tab.id);
    expect(panel?.hidden).toBe(tab !== tabs[0]);
  }
  expect(selectedSettingsPanel().textContent).toContain("基本設定");
});

it.each([
  ["一般", "general", "基本設定"], ["外観", "appearance", "外観"],
  ["プライバシー", "privacy", "共有とプライバシー"], ["連携", "integrations", "Spotify"],
  ["AI", "ai", "AI"], ["バックアップ", "backup", "バックアップと同期"], ["詳細", "advanced", "開発者向けの設定"],
])("selects the %s tab and records its hash", async (name, hash, content) => {
  await mount("#settings/general");
  await click(name);
  expect(location.hash).toBe(`#settings/${hash}`);
  expect(settingsTabs().find(tab => tab.getAttribute("aria-selected") === "true")?.textContent).toBe(name);
  expect(selectedSettingsPanel().textContent).toContain(content);
});

it.each(["general", "appearance", "privacy", "integrations", "ai", "backup", "advanced"])("restores settings/%s on initial load", async hash => {
  await mount(`#settings/${hash}`);
  expect(container.querySelector("h1")?.textContent).toBe("設定");
  expect(settingsTabs().find(tab => tab.getAttribute("aria-selected") === "true")?.getAttribute("aria-controls")).toContain(hash);
  expect(location.hash).toBe(`#settings/${hash}`);
});

it("moves settings tab focus and selection with arrows, Home and End", async () => {
  await mount("#settings/general");
  const tabs = settingsTabs();
  tabs[0].focus();
  for (const [key, index] of [["ArrowRight", 1], ["ArrowLeft", 0], ["ArrowLeft", 6], ["Home", 0], ["End", 6], ["ArrowRight", 0]] as const) {
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(tabs[index]);
    expect(tabs[index].getAttribute("aria-selected")).toBe("true");
    expect(tabs.filter(tab => tab.tabIndex === 0)).toEqual([tabs[index]]);
  }
});

it("opens a requested settings tab after navigating elsewhere", async () => {
  await mount("#settings/general");
  await click("ライブラリ");
  await act(async () => {
    location.hash = "#settings/ai";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(container.querySelector("h1")?.textContent).toBe("設定");
  expect(settingsTabs().find(tab => tab.getAttribute("aria-selected") === "true")?.textContent).toBe("AI");
});

it("returns to home when browser history restores the empty hash from settings", async () => {
  await mount("#settings/ai");
  await act(async () => {
    history.replaceState(null, "", "/dashboard.html");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(location.hash).toBe("");
  expect(container.querySelector("h1")?.textContent).toBe("ホーム");
});

it("keeps an unsaved display name while moving between settings tabs", async () => {
  await mount("#settings/general");
  const name = container.querySelector<HTMLInputElement>('input[maxlength="40"]')!;
  await act(async () => {
    name.value = "保存前の名前";
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("詳細");
  await click("一般");
  expect(container.querySelector<HTMLInputElement>('input[maxlength="40"]')?.value).toBe("保存前の名前");
  expect(sendMessage.mock.calls.some(([message]) => message.type === "settings-update")).toBe(false);
});

it("keeps an unsaved privacy choice while moving between settings tabs", async () => {
  await mount("#settings/privacy");
  const receive = selectedSettingsPanel().querySelector<HTMLInputElement>('input[value="receive"]')!;
  await act(async () => { receive.click(); });
  await click("一般");
  await click("プライバシー");
  expect(selectedSettingsPanel().querySelector<HTMLInputElement>('input[value="receive"]')?.checked).toBe(true);
  expect(sendMessage.mock.calls.some(([message]) => message.type === "consent-update")).toBe(false);
});

it("keeps an unsaved site input while moving between settings tabs", async () => {
  await mount("#settings/general");
  const input = container.querySelector<HTMLInputElement>('input[placeholder="example.com"]')!;
  await act(async () => {
    input.value = "draft.example.test";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("外観");
  await click("一般");
  expect(container.querySelector<HTMLInputElement>('input[placeholder="example.com"]')?.value).toBe("draft.example.test");
});

it("keeps a custom theme draft while moving between settings tabs", async () => {
  await mount("#settings/appearance");
  await click("今のテーマをもとに作る");
  const input = selectedSettingsPanel().querySelector<HTMLInputElement>('input[maxlength="40"]')!;
  await act(async () => {
    input.value = "保存前のテーマ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("一般");
  await click("外観");
  expect(selectedSettingsPanel().querySelector<HTMLInputElement>('input[maxlength="40"]')?.value).toBe("保存前のテーマ");
  expect(sendMessage.mock.calls.some(([message]) => message.type === "settings-update")).toBe(false);
});

it("saves a mistl connection and keeps unsubmitted model text across settings tabs", async () => {
  await mount("#settings/ai");
  const initialRevision = data.settings!.ai.updatedAt;
  const aiRevision = "2026-01-01T00:00:00.000Z";
  sendMessage.mockImplementationOnce(async ({ settings }) => {
    data.settings = { ...data.settings!, ...settings, ai: { ...settings.ai, updatedAt: aiRevision } };
    return { ok: true, aiRevision };
  });
  await click("この端末の mistl を追加");
  await act(async () => { storageChanged({ settings: { newValue: data.settings } }, "local"); });
  expect(container.querySelector(".snackbar-message")?.textContent).toBe("AI の設定を保存しました");
  const input = selectedSettingsPanel().querySelector<HTMLInputElement>(".ai-model-discovery input")!;
  await act(async () => {
    input.value = "unsubmitted-model";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("一般");
  await click("AI");
  expect(selectedSettingsPanel().textContent).toContain("mistl (この端末)");
  expect(selectedSettingsPanel().querySelector<HTMLInputElement>(".ai-model-discovery input")?.value).toBe("unsubmitted-model");
  expect(sendMessage.mock.calls.filter(([message]) => message.type === "settings-update")).toEqual([[expect.objectContaining({
    target: "background", type: "settings-update", aiRevision: initialRevision,
  })]]);
});

it("keeps outer AI selected when navigating the inner mistai tabs", async () => {
  await mount("#settings/ai");
  await click("タスク");
  expect(location.hash).toBe("#settings/ai");
  expect(settingsTabs().find(tab => tab.getAttribute("aria-selected") === "true")?.textContent).toBe("AI");
  expect(selectedSettingsPanel().querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("タスク");
});

it("saves the developer information toggle immediately from advanced settings", async () => {
  await mount("#settings/advanced");
  const input = selectedSettingsPanel().querySelector<HTMLInputElement>("#show-developer-info")!;
  await act(async () => { input.click(); });
  await act(async () => { await Promise.resolve(); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "settings-update", settings: { showDeveloperInfo: true } });
  expect(input.checked).toBe(true);
});

it("saves the listening history toggle immediately from privacy settings", async () => {
  await mount("#settings/privacy");
  const input = selectedSettingsPanel().querySelector<HTMLInputElement>("#listening-log-enabled")!;
  expect(input.checked).toBe(true);
  expect(selectedSettingsPanel().textContent).toContain("送信はしません");
  await act(async () => { input.click(); });
  await act(async () => { await Promise.resolve(); });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "settings-update", settings: { listeningLogEnabled: false } });
  expect(input.checked).toBe(false);
});

it("shows initial consent before the settings tabs without enabling backup", async () => {
  data.consent = undefined;
  await mount("#settings/backup");
  const consent = container.querySelector(".settings-layout .consent-panel")!;
  const tablist = container.querySelector('[role="tablist"][aria-label="設定"]')!;
  expect(consent.compareDocumentPosition(tablist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect([...consent.querySelectorAll<HTMLInputElement>('input[type="radio"]')].every(input => !input.checked)).toBe(true);
  expect(button("始める").disabled).toBe(true);
  expect(selectedSettingsPanel().querySelector<HTMLFieldSetElement>(".vault-access")?.disabled).toBe(true);
  expect(sendMessage.mock.calls.some(([message]) => message.type === "consent-update")).toBe(false);
});

it("opens privacy from the disabled sharing explanation", async () => {
  data.consent = { ...data.consent!, global: "receive" };
  await mount("#settings/general");
  const link = container.querySelector<HTMLAnchorElement>('#default-sharing-help a[href="#settings/privacy"]')!;
  expect(link).not.toBeNull();
  await act(async () => { link.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(settingsTabs().find(tab => tab.getAttribute("aria-selected") === "true")?.textContent).toBe("プライバシー");
});

it("starts playback through the configured background output", async () => {
  await mount();
  await click("再生");
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "start-playback", playbackTarget: "tab" });
  expect(openPanel).not.toHaveBeenCalled();
});

it("shows a recoverable error when starting playback fails", async () => {
  await mount();
  sendMessage.mockResolvedValueOnce({ ok: false, error: "fixture playback failure" });
  await click("再生");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("fixture playback failure");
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
  const input = container.querySelector<HTMLInputElement>('input[maxlength="40"]')!;
  await act(async () => {
    input.value = "編集中の名前";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await replaceSites([]);
  expect(input.value).toBe("編集中の名前");
  await click("表示名を保存");
  const request = sendMessage.mock.calls.map(([message]) => message).find(message => message.type === "settings-update");
  expect(request.settings.displayName).toBe("編集中の名前");
  expect(request.settings).not.toHaveProperty("overlayHiddenSites");
});

it.each([
  ["shareByDefault", "自分で追加する曲を匿名で共有する"],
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
  const name = container.querySelector<HTMLInputElement>('input[maxlength="40"]')!;
  await act(async () => {
    name.value = "編集中の名前";
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  data.consent = { ...data.consent!, autoImport: false };
  data.settings = { ...data.settings!, shareByDefault: false, autoImport: false, overlayEnabled: false, playbackTarget: "panel", aiTaggingEnabled: false };
  await act(async () => { storageChanged({ settings: { newValue: data.settings } }, "local"); });
  await act(async () => { await Promise.resolve(); });
  expect(name.value).toBe("編集中の名前");
  for (const label of ["自分で追加する曲を匿名で共有する", "聴いた曲を自動で取り込む", "ミニプレーヤーを表示する"]) {
    const input = [...container.querySelectorAll("label")].find(node => node.textContent?.includes(label))!.querySelector<HTMLInputElement>("input")!;
    expect(input.checked).toBe(false);
  }
  expect(container.querySelector<HTMLSelectElement>("label:has(option[value=panel]) select")?.value).toBe("panel");
  await click("表示名を保存");
  expect(sendMessage).toHaveBeenLastCalledWith({ target: "background", type: "settings-update", settings: {
    displayName: "編集中の名前",
  } });
});

it("opens settings and focuses the global overlay checkbox from its route", async () => {
  await mount();
  expect(container.querySelector("h1")?.textContent).toBe("設定");
  expect(settingsTabs().find(tab => tab.getAttribute("aria-selected") === "true")?.textContent).toBe("一般");
  expect(location.hash).toBe("#settings/general");
  const setting = container.querySelector("#overlay-enabled")!;
  expect(setting.classList.contains("overlay-highlight")).toBe(true);
  expect(document.activeElement).toBe(setting.querySelector("input"));
});

it("opens settings and focuses the matching hidden site's re-show button", async () => {
  await mount("#settings-overlay-site=second.example.test");
  expect(settingsTabs().find(tab => tab.getAttribute("aria-selected") === "true")?.textContent).toBe("一般");
  const row = container.querySelector(".overlay-hidden-sites .overlay-highlight")!;
  expect(row.querySelector("span")?.textContent).toBe("second.example.test");
  expect(document.activeElement).toBe(row.querySelector("button"));
});

it("returns an existing dashboard to the same settings route after navigation", async () => {
  await mount("#settings-overlay-site=first.example.test");
  expect(location.hash).toBe("#settings/general");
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

it("opens general and focuses a hidden site when its old route arrives on another settings tab", async () => {
  await mount("#settings/advanced");
  await act(async () => {
    location.hash = "#settings-overlay-site=second.example.test";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(settingsTabs().find(tab => tab.getAttribute("aria-selected") === "true")?.textContent).toBe("一般");
  expect(location.hash).toBe("#settings/general");
  const row = container.querySelector(".overlay-hidden-sites .overlay-highlight")!;
  expect(document.activeElement).toBe(row.querySelector("button"));
});
it("shows a shortened public DID and labels the friend name and anonymous sharing setting", async () => {
  data.did = "did:key:dummy-public-identity-for-dashboard-test";
  await mount();
  expect(container.textContent).toContain("フレンドに表示する名前");
  expect(container.textContent).toContain("自分で追加する曲を匿名で共有する");
  expect(container.textContent).toContain(`${data.did.slice(0, 18)}…${data.did.slice(-8)}`);
  expect(container.textContent).not.toContain(data.did);
});

it("saves the selected playback target immediately without consent UI", async () => {
  await mount();
  const select = container.querySelector<HTMLSelectElement>("label:has(option[value=panel]) select")!;
  expect(select.value).toBe("tab");
  expect([...select.options].map(option => option.textContent)).toEqual(["裏の YouTube タブ (ミニプレーヤーから操作)", "サイドパネル"]);
  await act(async () => {
    select.value = "panel";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(sendMessage).toHaveBeenCalledWith({ target: "background", type: "settings-update", settings: { playbackTarget: "panel" } });
  expect(container.querySelector("#in-page-playback, [role=dialog]")).toBeNull();
});

it("opens onboarding for an outdated consent and requires a fresh GLOBAL selection", async () => {
  data.consent = { version: 0, decidedAt: 1, global: "share", autoImport: true, allSites: true };
  await mount("#welcome");
  expect(container.querySelector("h1")?.textContent).toBe("はじめに");
  const start = [...container.querySelectorAll("button")].find(button => button.textContent === "始める")!;
  expect(start.disabled).toBe(true);
  expect([...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')].every(input => !input.checked)).toBe(true);
});

it("explains metadata destinations next to manual track addition", async () => {
  await mount();
  await click("ライブラリ");
  expect(container.querySelector(".add-form")?.textContent).toContain("iTunes / MusicBrainz");
});
