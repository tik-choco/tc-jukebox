import { afterEach, expect, it, vi } from "vitest";
import type { VaultController, VaultView } from "@tik-choco/mistvault";
import { subscribeVaultChanges } from "../src/offscreen/vault-changes";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("subscribes only while enabled and reconnects after a worker restart", async () => {
  vi.useFakeTimers();
  let view = { mode: "off", appEnabled: true } as VaultView;
  let update: (next: VaultView) => void = () => {};
  const ports: { message?: (message: unknown) => void; close?: () => void; disconnect: ReturnType<typeof vi.fn> }[] = [];
  const connect = vi.fn(() => {
    const port: typeof ports[number] = { disconnect: vi.fn() };
    ports.push(port);
    return { disconnect: port.disconnect,
      onMessage: { addListener: (cb: typeof port.message) => { port.message = cb; } },
      onDisconnect: { addListener: (cb: typeof port.close) => { port.close = cb; } },
    };
  });
  vi.stubGlobal("chrome", { runtime: { connect } });
  const changed = vi.fn();
  const controller = { getView: () => view, subscribe: (cb: typeof update) => { update = cb; return vi.fn(); } } as unknown as VaultController;
  const stop = subscribeVaultChanges(controller, changed);
  expect(connect).not.toHaveBeenCalled();
  view = { ...view, mode: "auto" };
  update(view);
  expect(connect).toHaveBeenCalledExactlyOnceWith({ name: "vault-data" });
  expect(changed).toHaveBeenCalledTimes(1);
  ports[0].message!({ type: "vault-data-changed" });
  expect(changed).toHaveBeenCalledTimes(2);
  ports[0].close!();
  await vi.advanceTimersByTimeAsync(1000);
  expect(connect).toHaveBeenCalledTimes(2);
  expect(changed).toHaveBeenCalledTimes(3);
  view = { ...view, mode: "off" };
  update(view);
  expect(ports[1].disconnect).toHaveBeenCalledOnce();
  ports[1].close!();
  await vi.advanceTimersByTimeAsync(2000);
  expect(connect).toHaveBeenCalledTimes(2);
  stop();
  expect(vi.getTimerCount()).toBe(0);
});
