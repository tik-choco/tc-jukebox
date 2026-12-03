import { afterEach, expect, it, vi } from "vitest";
import type { VaultView } from "@tik-choco/mistvault";
import en from "../public/_locales/en/messages.json";
import ja from "../public/_locales/ja/messages.json";
import zh_CN from "../public/_locales/zh_CN/messages.json";
import { createVaultRuntime } from "../src/offscreen/vault-runtime";
import { localizedMessage } from "../src/shared/localized-message";
import { parseSmartVault } from "../src/shared/smart-vault";

const smart = vi.hoisted(() => ({
  view: { status: "off" } as VaultView,
  listener: undefined as undefined | (() => void),
  dispose: vi.fn(),
  restoreNow: vi.fn(async () => {}),
  unsubscribe: vi.fn(),
}));
vi.mock("../src/offscreen/smart-vault", () => ({ createSmartVaultRuntime: () => ({
  controller: { getView: () => smart.view, subscribe: (listener: () => void) => {
    smart.listener = listener; return smart.unsubscribe;
  }, restoreNow: smart.restoreNow }, dispose: smart.dispose,
}) }));
vi.mock("../src/offscreen/vault-adapter", () => ({ createVaultAdapter: () => ({
  adapter: { app: "tc-jukebox", schema: "tc-jukebox/v1", snapshot: vi.fn(), parse: vi.fn(),
    merge: vi.fn(), apply: vi.fn(), subscribe: () => () => {} }, changed: vi.fn(),
}) }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

const vaultErrorKeys = (Object.keys(ja) as (keyof typeof ja)[]).filter(key => key.startsWith("vaultError"));

it.each(Object.entries({ ja, en, zh_CN }))("provides every vault error in %s", (locale, catalog) => {
  vi.stubGlobal("chrome", { i18n: { getUILanguage: () => locale } });
  for (const key of vaultErrorKeys) {
    expect(catalog[key].message.trim(), key).not.toBe("");
    expect(localizedMessage(key), key).toBe(catalog[key].message);
  }
  expect(() => parseSmartVault("x".repeat(2 * 1024 * 1024))).toThrow(catalog.vaultErrorSmartSize.message);
  const items = Object.fromEntries(Array.from({ length: 201 }, (_, index) => [index, {}]));
  expect(() => parseSmartVault({ items, deleted: {}, prunedBefore: 0 })).toThrow(catalog.vaultErrorSmartCount.message);
});

function fixture() {
  smart.view = { mode: "auto", appEnabled: true, status: "saved" } as VaultView;
  const values = new Map<string, string>();
  const storage = {
    get length() { return values.size; },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); }, clear: () => values.clear(),
  };
  vi.stubGlobal("window", new EventTarget());
  let receive: (message: unknown, sender: chrome.runtime.MessageSender, reply: (response: unknown) => void) => unknown;
  const sendMessage = vi.fn(async (_message: unknown) => {});
  vi.stubGlobal("chrome", { runtime: {
    id: "dummy-extension", getURL: (path: string) => `chrome-extension://dummy-extension/${path}`,
    sendMessage, onMessage: { addListener: (listener: typeof receive) => { receive = listener; }, removeListener: vi.fn() },
  } });
  vi.stubGlobal("BroadcastChannel", class { close() {} });
  const vault = createVaultRuntime(async () => {}, { storage, isCurrent: () => true, invalidate: vi.fn() });
  let mainView = { ...vault.controller.getView(), mode: "auto", appEnabled: true, status: "saved" } as VaultView;
  vi.spyOn(vault.controller, "getView").mockImplementation(() => mainView);
  const command = (method: string) => {
    const reply = vi.fn();
    receive({ target: "offscreen", type: "vault-command", method, args: [] },
      { id: "dummy-extension", url: "chrome-extension://dummy-extension/dashboard.html" }, reply);
    return reply;
  };
  return { vault, sendMessage, command, mainView: (patch: Partial<VaultView>) => { mainView = { ...mainView, ...patch }; } };
}

it("publishes automatic smart sync errors and serves them when the dashboard refreshes", async () => {
  const app = fixture();
  try {
    smart.view = { ...smart.view, status: "error", error: localizedMessage("vaultErrorSmartSize") };
    smart.listener!();
    expect(app.sendMessage).toHaveBeenLastCalledWith({ target: "dashboard", type: "vault-view",
      view: expect.objectContaining(smart.view) });
    const reply = app.command("getView");
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true, value: expect.objectContaining(smart.view) }));
    smart.view = { ...smart.view, status: "restored", error: undefined };
    smart.listener!();
    expect(app.sendMessage).toHaveBeenLastCalledWith({ target: "dashboard", type: "vault-view",
      view: expect.objectContaining({ status: "saved" }) });
  } finally { app.vault.dispose(); }
  expect(smart.unsubscribe).toHaveBeenCalledOnce();
});

it("keeps a caught smart restore failure visible after a manual command resolves", async () => {
  const app = fixture();
  try {
    smart.restoreNow.mockImplementationOnce(async () => {
      smart.view = { ...smart.view, status: "error", error: localizedMessage("vaultErrorSmartCount") };
      smart.listener!();
    });
    const restored = app.command("restoreNow");
    await vi.waitFor(() => expect(restored).toHaveBeenCalledWith({ ok: true, value: undefined }));
    const refreshed = app.command("getView");
    await vi.waitFor(() => expect(refreshed).toHaveBeenCalledWith({ ok: true, value: expect.objectContaining(smart.view) }));
  } finally { app.vault.dispose(); }
});

it.each(["saving", "restoring"] as const)("preserves the main %s status while exposing the smart error", async status => {
  const app = fixture();
  try {
    app.mainView({ status });
    smart.view = { ...smart.view, status: "error", error: "スマート同期のエラー" };
    smart.listener!();
    expect(app.sendMessage).toHaveBeenLastCalledWith({ target: "dashboard", type: "vault-view",
      view: expect.objectContaining({ status, error: smart.view.error }) });
    const refreshed = app.command("getView");
    await vi.waitFor(() => expect(refreshed).toHaveBeenCalledWith({ ok: true,
      value: expect.objectContaining({ status, error: smart.view.error }) }));
  } finally { app.vault.dispose(); }
});

it("retains simultaneous main and smart error reasons", () => {
  const app = fixture();
  try {
    app.mainView({ status: "error", error: "保管庫のエラー" });
    smart.view = { ...smart.view, status: "error", error: "スマート同期のエラー" };
    smart.listener!();
    expect(app.sendMessage).toHaveBeenLastCalledWith({ target: "dashboard", type: "vault-view",
      view: expect.objectContaining({ status: "error", error: "保管庫のエラー\nスマート同期のエラー" }) });
  } finally { app.vault.dispose(); }
});

it.each([{ mode: "off" as const }, { appEnabled: false }])("hides stale smart errors when sync is disabled with %j", disabled => {
  const app = fixture();
  try {
    app.mainView({ ...disabled, status: "off" });
    smart.view = { ...smart.view, status: "error", error: "以前のエラー" };
    smart.listener!();
    expect(app.sendMessage).toHaveBeenLastCalledWith({ target: "dashboard", type: "vault-view",
      view: expect.objectContaining({ status: "off" }) });
    expect((app.sendMessage.mock.lastCall![0] as { view: VaultView }).view.error).toBeUndefined();
  } finally { app.vault.dispose(); }
});
