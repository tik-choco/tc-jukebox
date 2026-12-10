import { afterEach, expect, it, vi } from "vitest";
import { exposeVaultController } from "@tik-choco/mistvault";
import type { VaultController, VaultView } from "@tik-choco/mistvault";
import { createVaultProxy } from "../src/dashboard/vault-proxy";
import { VAULT_CHANNEL_NAME, broadcastVaultChannel } from "../src/shared/vault-channel";

const initial: VaultView = {
  mode: "off", appEnabled: true, room: "", autoRoom: "", hasCode: false,
  status: "off", savedAt: 0, restoredAt: 0, lastSeq: 0,
  parts: { stored: 0, pending: 0, omitted: 0 },
};

afterEach(() => { vi.useRealTimers(); });

function fixture(options?: { timeoutMs?: number; failGetView?: boolean; failRestore?: boolean }) {
  let currentView: VaultView = { ...initial };
  let failNextGetView = false;
  const listeners = new Set<(view: VaultView) => void>();
  const calls: [string, unknown[]][] = [];
  let secretCode: string | null = "dummy-generated-in-memory";

  const controller: VaultController = {
    getView() {
      if (failNextGetView) throw new Error("dummy vault unavailable");
      return currentView;
    },
    subscribe(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    enable() { calls.push(["enable", []]); currentView = { ...currentView, mode: "auto" }; listeners.forEach(cb => cb(currentView)); },
    disable() { calls.push(["disable", []]); currentView = { ...currentView, mode: "off" }; listeners.forEach(cb => cb(currentView)); },
    setAppEnabled(on) { calls.push(["setAppEnabled", [on]]); currentView = { ...currentView, appEnabled: on }; listeners.forEach(cb => cb(currentView)); },
    configure(mode, room) {
      calls.push(["configure", room === undefined ? [mode] : [mode, room]]);
      currentView = { ...currentView, mode, room: room ?? "" };
      listeners.forEach(cb => cb(currentView));
      return true;
    },
    importCode(code) { calls.push(["importCode", [code]]); secretCode = code; return true; },
    revealCode() { calls.push(["revealCode", []]); return secretCode; },
    async saveNow() { calls.push(["saveNow", []]); },
    async restoreNow() {
      calls.push(["restoreNow", []]);
      if (options?.failRestore) throw new Error("dummy operation failed");
    },
    dispose() { listeners.clear(); },
  };

  const peers = new Set<{ listeners: Set<(event: MessageEvent) => void>; closed: boolean }>();
  const closes: ReturnType<typeof vi.fn>[] = [];
  const openChannel = vi.fn((name: string) => {
    const endpoint = { listeners: new Set<(event: MessageEvent) => void>(), closed: false };
    peers.add(endpoint);
    const close = vi.fn(() => { endpoint.closed = true; endpoint.listeners.clear(); peers.delete(endpoint); });
    closes.push(close);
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
      close,
    } as unknown as BroadcastChannel;
  });

  const serverChannel = openChannel(VAULT_CHANNEL_NAME);
  const stopExpose = exposeVaultController(controller, broadcastVaultChannel(serverChannel));
  failNextGetView = options?.failGetView === true;
  const proxy = createVaultProxy(openChannel, { timeoutMs: options?.timeoutMs });
  return {
    proxy, calls, openChannel, closes,
    pushView(next: VaultView) { currentView = next; listeners.forEach(cb => cb(next)); },
    disposeServer() { stopExpose(); serverChannel.close(); },
  };
}

it("does no work until refreshed and starts with an off view", () => {
  const { proxy, openChannel, calls, disposeServer } = fixture();
  expect(proxy.getView().mode).toBe("off");
  expect(openChannel).toHaveBeenCalledTimes(1); // server only
  expect(calls).toEqual([]);
  proxy.dispose();
  disposeServer();
});

it("relays every operation directly over exposeVaultController/connectVaultController and updates views", async () => {
  const { proxy, calls, closes, disposeServer } = fixture();
  await proxy.refresh();
  await proxy.enable();
  await proxy.disable();
  await proxy.setAppEnabled(true);
  await proxy.configure("custom", "dummy-room");
  await proxy.configure("auto");
  await proxy.saveNow();
  await proxy.restoreNow();
  expect(calls).toEqual([
    ["enable", []], ["disable", []], ["setAppEnabled", [true]],
    ["configure", ["custom", "dummy-room"]], ["configure", ["auto"]],
    ["saveNow", []], ["restoreNow", []],
  ]);
  expect(proxy.getView()).toMatchObject({ mode: "auto", room: "" });
  proxy.dispose();
  expect(closes[1]).toHaveBeenCalledOnce();
  disposeServer();
});

it("reveals and imports codes without leaking them into observable views", async () => {
  const { proxy, calls, disposeServer } = fixture();
  const subscriber = vi.fn();
  proxy.subscribe(subscriber);
  await proxy.refresh();
  expect(await proxy.revealCode()).toBe("dummy-generated-in-memory");
  expect(await proxy.importCode("dummy-generated-in-memory")).toBe(true);
  expect(calls).toEqual([["revealCode", []], ["importCode", ["dummy-generated-in-memory"]]]);
  expect(JSON.stringify(proxy.getView())).not.toContain("dummy-generated-in-memory");
  expect(JSON.stringify(subscriber.mock.calls)).not.toContain("dummy-generated-in-memory");
  proxy.dispose();
  disposeServer();
});

it("receives pushed views and stops delivering or accepting calls after disposal", async () => {
  const { proxy, pushView, disposeServer } = fixture();
  const subscriber = vi.fn();
  const unsubscribe = proxy.subscribe(subscriber);
  await proxy.refresh();
  const next = { ...initial, status: "saved" as const, savedAt: 12 };
  pushView(next);
  await vi.waitFor(() => expect(subscriber).toHaveBeenCalledWith(next));
  const countBeforeUnsub = subscriber.mock.calls.length;
  unsubscribe();
  pushView(initial);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(subscriber).toHaveBeenCalledTimes(countBeforeUnsub);
  proxy.dispose();
  await expect(proxy.saveNow()).rejects.toThrow("閉じられています");
  disposeServer();
});

it("reports remote failures and connection timeouts without claiming success", async () => {
  const f1 = fixture({ failRestore: true });
  await expect(f1.proxy.restoreNow()).rejects.toThrow("dummy operation failed");
  f1.proxy.dispose();
  f1.disposeServer();

  const f2 = fixture({ failGetView: true });
  await expect(f2.proxy.refresh()).rejects.toThrow("dummy vault unavailable");
  f2.proxy.dispose();
  f2.disposeServer();

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const f3 = fixture({ timeoutMs: 100 });
  f3.disposeServer();
  const refreshPromise = f3.proxy.refresh();
  const handled = refreshPromise.then(() => new Error("unexpected resolve"), err => err as Error);
  await vi.advanceTimersByTimeAsync(100);
  expect((await handled).message).toContain("保管庫に接続できません");
  const retry = f3.proxy.refresh().then(() => "ok", err => (err as Error).message);
  await vi.advanceTimersByTimeAsync(100);
  expect(await retry).toContain("保管庫に接続できません");
  f3.proxy.dispose();
});
