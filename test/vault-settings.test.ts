// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import type { VaultView } from "@tik-choco/mistvault";
import { VaultSettingsPanel } from "../src/dashboard/vault-settings";
import { createVaultSnapshot } from "../src/shared/vault-data";
import { VAULT_SETTING_FIELDS } from "../src/shared/vault-settings-fields";
import { vaultLocal } from "./vault-fixtures";

let container: HTMLDivElement;
let view: VaultView;
const sendMessage = vi.fn();
const secretMethods: string[] = [];
const dummyCode = "dummy-code-created-for-this-test";
let replyImmediately: boolean;
let replySecret: (() => void) | undefined;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  view = {
    mode: "off", appEnabled: true, room: "", autoRoom: "", hasCode: false,
    status: "off", savedAt: 0, restoredAt: 0, lastSeq: 0,
    parts: { stored: 0, pending: 0, omitted: 0 },
  };
  secretMethods.length = 0;
  replyImmediately = true;
  replySecret = undefined;
  sendMessage.mockReset().mockImplementation(async (request: { method: string }) => {
    if (request.method === "enable") view = { ...view, mode: "auto", hasCode: true, room: "dummy-room", autoRoom: "dummy-room" };
    return { ok: true, value: request.method === "getView" ? view : undefined };
  });
  vi.stubGlobal("chrome", { runtime: {
    id: "dummy-extension", sendMessage, getURL: (path: string) => `chrome-extension://dummy-extension/${path}`,
    onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
  } });
  vi.stubGlobal("BroadcastChannel", class {
    onmessage?: (event: { data: unknown }) => void;
    close() {}
    postMessage(request: { id: string; method: string }) {
      secretMethods.push(request.method);
      replySecret = () => this.onmessage?.({ data: { id: request.id, ok: true, value: dummyCode } });
      if (replyImmediately) queueMicrotask(replySecret);
    }
  });
});

afterEach(() => {
  render(null, container);
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); }
async function mount() { await act(async () => render(h(VaultSettingsPanel, {}), container)); await settle(); }

function button(text: string) {
  const found = [...container.querySelectorAll("button")].find(node => node.textContent === text);
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}

async function enable() {
  await act(async () => { container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
  await settle();
}

it("opens with backup off and explains the included and excluded data", async () => {
  await mount();
  expect(container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false);
  expect(sendMessage.mock.calls.map(([request]) => request.method)).toEqual(["getView"]);
  expect(secretMethods).toEqual([]);
  expect(container.textContent).toContain("DID の秘密鍵");
  expect(container.textContent).toContain("Spotify のトークン");
  expect(container.textContent).toContain("プレイリスト、ミックス");
});

it("enables backup and shows the room registration and restart instructions", async () => {
  await mount();
  await enable();
  expect(sendMessage).toHaveBeenCalledWith({ target: "offscreen", type: "vault-command", method: "enable", args: [] });
  expect(container.textContent).toContain("dummy-room");
  expect(container.textContent).toContain("Storage → 分散保管庫");
  expect(container.textContent).toContain("mistl escrow rooms add <room>");
  expect(container.textContent).toContain("mistl の再起動が必要");
});

it("reveals only after pressing the button and hides the code again", async () => {
  await mount();
  await enable();
  expect(container.textContent).not.toContain(dummyCode);
  expect(secretMethods).toEqual([]);
  await act(async () => { button("コードを表示").click(); });
  await settle();
  expect(container.querySelector<HTMLInputElement>('input[readonly]')?.value).toBe(dummyCode);
  expect(secretMethods).toEqual(["revealCode"]);
  expect(JSON.stringify(sendMessage.mock.calls)).not.toContain(dummyCode);
  await act(async () => { button("コードを隠す").click(); });
  expect(container.querySelector('input[readonly]')).toBeNull();
});

it("reports an offscreen failure in the settings panel", async () => {
  sendMessage.mockResolvedValueOnce({ ok: false, error: "dummy vault unavailable" });
  await mount();
  expect(container.querySelector('[role="status"]')?.textContent).toBe("dummy vault unavailable");
});

async function revealAndEnterCode() {
  await mount();
  await enable();
  await act(async () => { button("コードを表示").click(); });
  await settle();
  const revealed = container.querySelector<HTMLInputElement>('input[readonly]')!;
  const imported = container.querySelector<HTMLInputElement>('input[type="password"]')!;
  await act(async () => {
    imported.value = "dummy-import-code";
    imported.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(revealed.value).toBe(dummyCode);
  expect(button("コードを読み込む").disabled).toBe(false);
  return { revealed, imported };
}

function expectSecretsCleared(inputs: { revealed: HTMLInputElement; imported: HTMLInputElement }) {
  expect(inputs.revealed.value).toBe("");
  expect(inputs.imported.value).toBe("");
  expect(container.querySelector('input[readonly]')).toBeNull();
  expect(button("コードを読み込む").disabled).toBe(true);
  expect(button("コードを表示")).toBeDefined();
}

it("clears the displayed code and input after 60 seconds", async () => {
  await mount();
  await enable();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => { button("コードを表示").click(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const revealed = container.querySelector<HTMLInputElement>('input[readonly]')!;
  const imported = container.querySelector<HTMLInputElement>('input[type="password"]')!;
  await act(async () => {
    imported.value = "dummy-import-code";
    imported.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(59_999);
  });
  expect(revealed.value).toBe(dummyCode);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expectSecretsCleared({ revealed, imported });
});

it.each(["visibilitychange", "pagehide"])("clears secrets when the page receives %s", async event => {
  const inputs = await revealAndEnterCode();
  await act(async () => {
    if (event === "visibilitychange") {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      document.dispatchEvent(new Event(event));
    } else window.dispatchEvent(new Event(event));
  });
  expectSecretsCleared(inputs);
});

it("clears secrets when switching away from the settings tab and returning", async () => {
  const inputs = await revealAndEnterCode();
  await act(async () => { render(h("section", {}, "ライブラリ"), container); });
  expect(inputs.revealed.value).toBe("");
  expect(inputs.imported.value).toBe("");
  await mount();
  expectSecretsCleared(inputs);
});

it("hides the revealed code when the backup settings tab becomes inactive", async () => {
  const inputs = await revealAndEnterCode();
  await act(async () => { render(h(VaultSettingsPanel, { active: false }), container); });
  expect(inputs.revealed.value).toBe("");
  expect(container.querySelector('input[readonly]')).toBeNull();
  expect(button("コードを表示")).toBeDefined();
});

it("keeps the unsaved recovery code when switching between settings tabs", async () => {
  const inputs = await revealAndEnterCode();
  await act(async () => { render(h(VaultSettingsPanel, { active: false }), container); });
  await act(async () => { render(h(VaultSettingsPanel, { active: true }), container); });
  expect(inputs.imported.value).toBe("dummy-import-code");
  expect(button("コードを読み込む").disabled).toBe(false);
  expect(secretMethods).toEqual(["revealCode"]);
});

it("keeps an unsaved room name when switching between settings tabs", async () => {
  await mount();
  await enable();
  const room = [...container.querySelectorAll("label")].find(label => label.firstChild?.textContent === "保存先ルーム")!.querySelector("input")!;
  await act(async () => {
    room.value = "dummy-draft-room";
    room.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { render(h(VaultSettingsPanel, { active: false }), container); });
  await act(async () => { render(h(VaultSettingsPanel, { active: true }), container); });
  expect(room.value).toBe("dummy-draft-room");
  expect(sendMessage.mock.calls.some(([request]) => request.method === "configure")).toBe(false);
});

it("ignores a reveal response arriving after leaving the backup settings tab", async () => {
  await mount();
  await enable();
  replyImmediately = false;
  await act(async () => { button("コードを表示").click(); });
  await act(async () => { render(h(VaultSettingsPanel, { active: false }), container); });
  await act(async () => { replySecret!(); });
  await act(async () => { render(h(VaultSettingsPanel, { active: true }), container); });
  expect(container.querySelector('input[readonly]')).toBeNull();
});

it("ignores a reveal response arriving after the page was hidden", async () => {
  await mount();
  await enable();
  replyImmediately = false;
  await act(async () => { button("コードを表示").click(); });
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  await act(async () => { replySecret!(); });
  expect(container.querySelector('input[readonly]')).toBeNull();
});

it("describes exactly the settings included in the snapshot", async () => {
  await mount();
  const snapshot = createVaultSnapshot(vaultLocal());
  expect(Object.keys(snapshot.settings).sort()).toEqual(VAULT_SETTING_FIELDS.map(field => field.key).sort());
  const included = container.querySelector("details ul")!;
  for (const field of VAULT_SETTING_FIELDS) expect(included.textContent).toContain(field.label);
  expect(included.textContent).not.toContain("共有の初期値");
  expect(included.textContent).not.toContain("自動取り込み");
});
