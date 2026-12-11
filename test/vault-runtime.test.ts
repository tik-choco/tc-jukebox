import { afterEach, describe, expect, it, vi } from "vitest";
import { connectVaultController, generateVaultCode } from "@tik-choco/mistvault";
import { VAULT_CHANNEL_NAME, broadcastVaultChannel } from "../src/shared/vault-channel";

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
vi.mock("../src/offscreen/vault-adapter", () => ({ createVaultAdapter: () => ({
  adapter: { app: "tc-jukebox", schema: "tc-jukebox/v1", snapshot: vi.fn(), parse: vi.fn(),
    merge: vi.fn(), apply: vi.fn(), subscribe: () => () => {} }, changed: vi.fn(),
}) }));

afterEach(() => { createVaultCalls.length = 0; vi.unstubAllGlobals(); vi.clearAllMocks(); });

function createChannelBus() {
  const peers = new Set<{ listeners: Set<(event: MessageEvent) => void>; closed: boolean }>();
  const messages: unknown[] = [];
  const channels: { close: ReturnType<typeof vi.fn> }[] = [];
  const openChannel = (name: string) => {
    const endpoint = { listeners: new Set<(event: MessageEvent) => void>(), closed: false };
    peers.add(endpoint);
    const close = vi.fn(() => {
      endpoint.closed = true;
      endpoint.listeners.clear();
      peers.delete(endpoint);
    });
    channels.push({ close });
    return {
      name,
      postMessage(data: unknown) {
        if (endpoint.closed) return;
        messages.push(data);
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
  };
  return { openChannel, messages, channels };
}

async function runtime() {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    get length() { return values.size; }, key: (index: number) => [...values.keys()][index] ?? null,
  });
  vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  const sendMessage = vi.fn(async (_message: unknown) => {});
  vi.stubGlobal("chrome", { runtime: {
    id: "dummy-extension", getURL: (path: string) => `chrome-extension://dummy-extension/${path}`,
    sendMessage, onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
  } });
  const bus = createChannelBus();
  const { createVaultRuntime } = await import("../src/offscreen/vault-runtime");
  const ensureReady = vi.fn(async () => {});
  let current = true;
  const vault = createVaultRuntime(ensureReady, {
    storage: localStorage, isCurrent: () => current, invalidate: () => { current = false; },
  }, bus.openChannel);
  const clientChannel = bus.openChannel(VAULT_CHANNEL_NAME);
  const remote = connectVaultController(broadcastVaultChannel(clientChannel), { timeoutMs: 200 });
  return {
    ...vault, ensureReady, sendMessage, remote, bus, clientChannel,
    invalidateCurrent() { current = false; },
    disposeAll() { remote.dispose(); clientChannel.close(); vault.dispose(); },
  };
}

describe("offscreen vault runtime", () => {
  it("starts off with whenHidden polling enabled and creates no transport, node or application snapshot request", async () => {
    const vault = await runtime();
    try {
      expect(vault.controller.getView().mode).toBe("off");
      // The main vault, smart playlists and saved radio stations.
      expect(createVaultCalls).toHaveLength(3);
      for (const options of createVaultCalls) {
        expect(options).toMatchObject({ poll: { whenHidden: true } });
      }
      await Promise.resolve();
      expect(transport).not.toHaveBeenCalled();
      expect(vault.ensureReady).not.toHaveBeenCalled();
      expect(vault.sendMessage).not.toHaveBeenCalled();
    } finally { vault.disposeAll(); }
  });

  it("rejects reserved rooms, overly long inputs, and invalid RPC methods", async () => {
    const vault = await runtime();
    try {
      await expect(vault.remote.configure("custom", "tc-jukebox")).resolves.toBe(false);
      await expect(vault.remote.importCode("x".repeat(257))).resolves.toBe(false);
      expect(vault.controller.getView().mode).toBe("off");
      const raw = broadcastVaultChannel(vault.clientChannel);
      const reply = await new Promise<{ ok: boolean; error?: string }>(resolve => {
        const stop = raw.onMessage(msg => {
          const res = msg as { type?: string; id?: string; ok: boolean; error?: string };
          if (res?.type === "response" && res.id === "bad-1") { stop(); resolve(res); }
        });
        raw.send({ mistvault: "vault-rpc", type: "request", id: "bad-1", method: "unknownMethod", args: [] });
      });
      expect(reply.ok).toBe(false);
      expect(typeof reply.error).toBe("string");
    } finally { vault.disposeAll(); }
  });

  it("imports and reveals generated codes via exposeVaultController without touching chrome.runtime", async () => {
    const vault = await runtime();
    try {
      const code = generateVaultCode();
      expect(await vault.remote.importCode(code)).toBe(true);
      expect(await vault.remote.revealCode()).toBe(code);
      expect(vault.sendMessage).not.toHaveBeenCalled();
      vault.invalidateCurrent();
      await expect(vault.remote.revealCode()).rejects.toThrow();
    } finally { vault.disposeAll(); }
    expect(vault.bus.channels[0].close).toHaveBeenCalledOnce();
  });
});
