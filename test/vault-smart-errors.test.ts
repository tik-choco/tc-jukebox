import { afterEach, expect, it, vi } from "vitest";
import { connectVaultController } from "@tik-choco/mistvault";
import type { VaultView } from "@tik-choco/mistvault";
import en from "../public/_locales/en/messages.json";
import ja from "../public/_locales/ja/messages.json";
import zh_CN from "../public/_locales/zh_CN/messages.json";
import { createVaultRuntime } from "../src/offscreen/vault-runtime";
import { VAULT_CHANNEL_NAME, broadcastVaultChannel } from "../src/shared/vault-channel";
import { localizedMessage } from "../src/shared/localized-message";
import { parseSmartVault } from "../src/shared/smart-vault";

const smart = vi.hoisted(() => ({
  view: { status: "off" } as VaultView,
  listener: undefined as undefined | (() => void),
  dispose: vi.fn(),
  saveNow: vi.fn(async () => {}),
  restoreNow: vi.fn(async () => {}),
  unsubscribe: vi.fn(),
}));
vi.mock("../src/offscreen/smart-vault", () => ({ createSmartVaultRuntime: () => ({
  controller: { getView: () => smart.view, subscribe: (listener: () => void) => {
    smart.listener = listener; return smart.unsubscribe;
  }, saveNow: smart.saveNow, restoreNow: smart.restoreNow }, dispose: smart.dispose,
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

function createChannelBus() {
  const peers = new Set<{ listeners: Set<(event: MessageEvent) => void>; closed: boolean }>();
  return (name: string) => {
    const endpoint = { listeners: new Set<(event: MessageEvent) => void>(), closed: false };
    peers.add(endpoint);
    return {
      name,
      postMessage(data: unknown) {
        if (endpoint.closed) return;
        for (const other of [...peers]) {
          if (other === endpoint || other.closed) continue;
          queueMicrotask(() => {
            if (other.closed) return;
            const event = { data } as MessageEvent;
            for (const listener of [...other.listeners]) listener(event);
          });
        }
      },
      addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        if (type === "message" && typeof listener === "function") endpoint.listeners.add(listener as (event: MessageEvent) => void);
      },
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        if (type === "message" && typeof listener === "function") endpoint.listeners.delete(listener as (event: MessageEvent) => void);
      },
      close() { endpoint.closed = true; endpoint.listeners.clear(); peers.delete(endpoint); },
    } as unknown as BroadcastChannel;
  };
}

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
  vi.stubGlobal("chrome", { runtime: {
    id: "dummy-extension", getURL: (path: string) => `chrome-extension://dummy-extension/${path}`,
    sendMessage: vi.fn(async () => {}), onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
  } });
  const openChannel = createChannelBus();
  const vault = createVaultRuntime(async () => {}, { storage, isCurrent: () => true, invalidate: vi.fn() }, openChannel);
  let mainView = { ...vault.controller.getView(), mode: "auto", appEnabled: true, status: "saved" } as VaultView;
  vi.spyOn(vault.controller, "getView").mockImplementation(() => mainView);
  const views: VaultView[] = [];
  const clientChannel = openChannel(VAULT_CHANNEL_NAME);
  const remote = connectVaultController(broadcastVaultChannel(clientChannel), { timeoutMs: 200 });
  const unsub = remote.subscribe(next => views.push(next));
  async function getViewRpc(): Promise<VaultView> {
    const probeChannel = openChannel(VAULT_CHANNEL_NAME);
    try {
      const probe = connectVaultController(broadcastVaultChannel(probeChannel), { timeoutMs: 200 });
      return await new Promise<VaultView>(resolve => {
        const stop = probe.subscribe(view => { stop(); probe.dispose(); resolve(view); });
      });
    } finally { probeChannel.close(); }
  }
  return {
    vault, remote, views, getViewRpc,
    mainView: (patch: Partial<VaultView>) => { mainView = { ...mainView, ...patch }; },
    dispose() { unsub(); remote.dispose(); clientChannel.close(); vault.dispose(); },
  };
}

it("publishes automatic smart sync errors and serves them when the dashboard refreshes", async () => {
  const app = fixture();
  try {
    smart.view = { ...smart.view, status: "error", error: localizedMessage("vaultErrorSmartSize") };
    smart.listener!();
    await vi.waitFor(() => expect(app.views.at(-1)).toMatchObject(smart.view));
    expect(await app.getViewRpc()).toMatchObject(smart.view);
    smart.view = { ...smart.view, status: "restored", error: undefined };
    smart.listener!();
    await vi.waitFor(() => expect(app.views.at(-1)).toMatchObject({ status: "saved" }));
  } finally { app.dispose(); }
  expect(smart.unsubscribe).toHaveBeenCalledOnce();
});

it("keeps a caught smart restore failure visible after a manual command resolves", async () => {
  const app = fixture();
  try {
    smart.restoreNow.mockImplementationOnce(async () => {
      smart.view = { ...smart.view, status: "error", error: localizedMessage("vaultErrorSmartCount") };
      smart.listener!();
    });
    await app.remote.restoreNow();
    expect(await app.getViewRpc()).toMatchObject(smart.view);
  } finally { app.dispose(); }
});

it.each(["saving", "restoring"] as const)("preserves the main %s status while exposing the smart error", async status => {
  const app = fixture();
  try {
    app.mainView({ status });
    smart.view = { ...smart.view, status: "error", error: "スマート同期のエラー" };
    smart.listener!();
    await vi.waitFor(() => expect(app.views.at(-1)).toMatchObject({ status, error: smart.view.error }));
    expect(await app.getViewRpc()).toMatchObject({ status, error: smart.view.error });
  } finally { app.dispose(); }
});

it("retains simultaneous main and smart error reasons", async () => {
  const app = fixture();
  try {
    app.mainView({ status: "error", error: "保管庫のエラー" });
    smart.view = { ...smart.view, status: "error", error: "スマート同期のエラー" };
    smart.listener!();
    await vi.waitFor(() => expect(app.views.at(-1)).toMatchObject({
      status: "error", error: "保管庫のエラー\nスマート同期のエラー",
    }));
  } finally { app.dispose(); }
});

it.each([{ mode: "off" as const }, { appEnabled: false }])("hides stale smart errors when sync is disabled with %j", async disabled => {
  const app = fixture();
  try {
    app.mainView({ ...disabled, status: "off" });
    smart.view = { ...smart.view, status: "error", error: "以前のエラー" };
    smart.listener!();
    await vi.waitFor(() => expect(app.views.at(-1)).toMatchObject({ status: "off" }));
    expect(app.views.at(-1)!.error).toBeUndefined();
  } finally { app.dispose(); }
});
