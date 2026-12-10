// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { exposeVaultController } from "@tik-choco/mistvault";
import type { VaultController, VaultMode, VaultView } from "@tik-choco/mistvault";
import { VaultSettingsPanel } from "../src/dashboard/vault-settings";
import { createVaultSnapshot } from "../src/shared/vault-data";
import { VAULT_CHANNEL_NAME, broadcastVaultChannel } from "../src/shared/vault-channel";
import { VAULT_SETTING_FIELDS } from "../src/shared/vault-settings-fields";
import { vaultLocal } from "./vault-fixtures";

let container: HTMLDivElement;
let view: VaultView;
let failGetView = false;
const calls: [string, unknown[]][] = [];
const dummyCode = "dummy-code-created-for-this-test";
let replyImmediately: boolean;
let releaseSecret: (() => void) | undefined;
let stopExpose: (() => void) | undefined;
let serverChannel: BroadcastChannel | undefined;
const runtimeSendMessage = vi.fn();

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  view = {
    mode: "off", appEnabled: true, room: "", autoRoom: "", hasCode: false,
    status: "off", savedAt: 0, restoredAt: 0, lastSeq: 0,
    parts: { stored: 0, pending: 0, omitted: 0 },
  };
  failGetView = false;
  calls.length = 0;
  replyImmediately = true;
  releaseSecret = undefined;
  runtimeSendMessage.mockReset();

  const peers = new Set<{ listeners: Set<(event: MessageEvent) => void>; closed: boolean }>();
  vi.stubGlobal("BroadcastChannel", class {
    private endpoint = { listeners: new Set<(event: MessageEvent) => void>(), closed: false };
    constructor(public name: string) { peers.add(this.endpoint); }
    postMessage(data: unknown) {
      if (this.endpoint.closed) return;
      for (const other of [...peers]) {
        if (other === this.endpoint || other.closed) continue;
        queueMicrotask(() => {
          if (other.closed) return;
          const event = { data } as MessageEvent;
          for (const listener of [...other.listeners]) listener(event);
        });
      }
    }
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === "message" && typeof listener === "function") this.endpoint.listeners.add(listener as (event: MessageEvent) => void);
    }
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === "message" && typeof listener === "function") this.endpoint.listeners.delete(listener as (event: MessageEvent) => void);
    }
    close() { this.endpoint.closed = true; this.endpoint.listeners.clear(); peers.delete(this.endpoint); }
  });
  vi.stubGlobal("chrome", { runtime: {
    id: "dummy-extension", sendMessage: runtimeSendMessage, getURL: (path: string) => `chrome-extension://dummy-extension/${path}`,
    onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
  } });

  const listeners = new Set<(v: VaultView) => void>();
  const controller: VaultController = {
    getView() {
      if (failGetView) throw new Error("dummy vault unavailable");
      return view;
    },
    subscribe(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    enable() {
      calls.push(["enable", []]);
      view = { ...view, mode: "auto", hasCode: true, room: "dummy-room", autoRoom: "dummy-room" };
      listeners.forEach(cb => cb(view));
    },
    disable() {
      calls.push(["disable", []]);
      view = { ...view, mode: "off", room: "" };
      listeners.forEach(cb => cb(view));
    },
    setAppEnabled(on) {
      calls.push(["setAppEnabled", [on]]);
      view = { ...view, appEnabled: on };
      listeners.forEach(cb => cb(view));
    },
    configure(mode: VaultMode, room?: string) {
      calls.push(["configure", room === undefined ? [mode] : [mode, room]]);
      view = { ...view, mode, room: room ?? "" };
      listeners.forEach(cb => cb(view));
      return true;
    },
    importCode(code) { calls.push(["importCode", [code]]); return true; },
    revealCode() {
      calls.push(["revealCode", []]);
      return dummyCode;
    },
    async saveNow() { calls.push(["saveNow", []]); },
    async restoreNow() { calls.push(["restoreNow", []]); },
    dispose() { listeners.clear(); },
  };
  // Intercept revealCode delay when replyImmediately is false.
  serverChannel = new BroadcastChannel(VAULT_CHANNEL_NAME);
  const rawChannel = broadcastVaultChannel(serverChannel);
  stopExpose = exposeVaultController(controller, {
    send: msg => rawChannel.send(msg),
    onMessage: cb => rawChannel.onMessage(msg => {
      const m = msg as { method?: unknown };
      if (!replyImmediately && m?.method === "revealCode") {
        releaseSecret = () => cb(msg);
        return;
      }
      cb(msg);
    }),
  });
});

afterEach(() => {
  render(null, container);
  container.remove();
  stopExpose?.();
  serverChannel?.close();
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
  expect(calls).toEqual([]);
  expect(runtimeSendMessage).not.toHaveBeenCalled();
  expect(container.textContent).toContain("DID の秘密鍵");
  expect(container.textContent).toContain("Spotify のトークン");
  expect(container.textContent).toContain("プレイリスト、ミックス");
});

it("enables backup and shows the room registration and restart instructions", async () => {
  await mount();
  await enable();
  expect(calls).toContainEqual(["enable", []]);
  expect(container.textContent).toContain("dummy-room");
  expect(container.textContent).toContain("Storage → 分散保管庫");
  expect(container.textContent).toContain("mistl escrow rooms add <room>");
  expect(container.textContent).toContain("mistl の再起動が必要");
});

it("reveals only after pressing the button and hides the code again", async () => {
  await mount();
  await enable();
  expect(container.textContent).not.toContain(dummyCode);
  expect(calls.some(([method]) => method === "revealCode")).toBe(false);
  await act(async () => { button("コードを表示").click(); });
  await settle();
  expect(container.querySelector<HTMLInputElement>('input[readonly]')?.value).toBe(dummyCode);
  expect(calls.filter(([method]) => method === "revealCode")).toHaveLength(1);
  expect(runtimeSendMessage).not.toHaveBeenCalled();
  await act(async () => { button("コードを隠す").click(); });
  expect(container.querySelector('input[readonly]')).toBeNull();
});

it("reports an offscreen failure in the settings panel", async () => {
  failGetView = true;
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
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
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
  expect(calls.filter(([method]) => method === "revealCode")).toHaveLength(1);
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
  expect(calls.some(([method]) => method === "configure")).toBe(false);
});

it("ignores a reveal response arriving after leaving the backup settings tab", async () => {
  await mount();
  await enable();
  replyImmediately = false;
  await act(async () => { button("コードを表示").click(); });
  await act(async () => { render(h(VaultSettingsPanel, { active: false }), container); });
  await act(async () => { releaseSecret!(); });
  await settle();
  await act(async () => { render(h(VaultSettingsPanel, { active: true }), container); });
  expect(container.querySelector('input[readonly]')).toBeNull();
});

it("ignores a reveal response arriving after the page was hidden", async () => {
  await mount();
  await enable();
  replyImmediately = false;
  await act(async () => { button("コードを表示").click(); });
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  await act(async () => { releaseSecret!(); });
  await settle();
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
