import { afterEach, expect, it, vi } from "vitest";
import type { VaultController, VaultView } from "@tik-choco/mistvault";
import { appStateKey, loadAppState, saveAppState } from "@tik-choco/mistvault";
import { SMART_VAULT_APP } from "../src/shared/smart-vault";
import { createSmartVaultRuntime } from "../src/offscreen/smart-vault";

const createVaultCalls = vi.hoisted(() => [] as unknown[]);
vi.mock("@tik-choco/mistvault", async importOriginal => {
  const actual = await importOriginal<typeof import("@tik-choco/mistvault")>();
  return { ...actual, createVault: (options: Parameters<typeof actual.createVault>[0]) => {
    createVaultCalls.push(options);
    return actual.createVault(options);
  } };
});
const transport = vi.hoisted(() => vi.fn());
vi.mock("../src/offscreen/vault-transport", () => ({ createVaultTransport: transport }));
afterEach(() => { createVaultCalls.length = 0; vi.unstubAllGlobals(); vi.clearAllMocks(); });

function fixture(enabled: boolean) {
  const values = new Map<string, string>();
  const storage = {
    get length() { return values.size; },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => values.clear(),
  };
  const sendMessage = vi.fn();
  const connect = vi.fn();
  vi.stubGlobal("chrome", { runtime: { sendMessage, connect } });
  vi.stubGlobal("window", new EventTarget());
  let view = { mode: "off", appEnabled: enabled } as VaultView;
  let listener: (view: VaultView) => void = () => {};
  const main = { getView: () => view, subscribe(next: typeof listener) { listener = next; return vi.fn(); } } as unknown as VaultController;
  return { storage, sendMessage, connect, main, change(enabled: boolean) {
    view = { ...view, appEnabled: enabled }; listener(view);
  } };
}

it("stays off with existing default settings and never creates network transports or snapshots", async () => {
  const app = fixture(true);
  const ensureReady = vi.fn(async () => {});
  const runtime = createSmartVaultRuntime(app.main, app.storage, ensureReady, () => true);
  try {
    expect(createVaultCalls).toEqual([expect.objectContaining({ poll: { whenHidden: true } })]);
    expect(runtime.controller.getView()).toMatchObject({ mode: "off", appEnabled: true });
    await Promise.resolve();
    expect(transport).not.toHaveBeenCalled();
    expect(ensureReady).not.toHaveBeenCalled();
    expect(app.sendMessage).not.toHaveBeenCalled();
    expect(app.connect).not.toHaveBeenCalled();
  } finally { runtime.dispose(); }
});

it("matches the existing app opt-out before starting and mirrors subsequent app changes", () => {
  const app = fixture(false);
  saveAppState(SMART_VAULT_APP, { ...loadAppState(SMART_VAULT_APP, app.storage), enabled: true }, app.storage);
  const runtime = createSmartVaultRuntime(app.main, app.storage, async () => {}, () => true);
  try {
    expect(runtime.controller.getView().appEnabled).toBe(false);
    expect(loadAppState(SMART_VAULT_APP, app.storage).enabled).toBe(false);
    app.change(true);
    expect(runtime.controller.getView().appEnabled).toBe(true);
    app.change(false);
    expect(runtime.controller.getView().appEnabled).toBe(false);
    expect(app.storage.getItem(appStateKey("tc-jukebox"))).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  } finally { runtime.dispose(); }
});
