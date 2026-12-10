import { afterEach, describe, expect, it, vi } from "vitest";
import { generateVaultCode } from "@tik-choco/mistvault";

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

async function runtime() {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    get length() { return values.size; }, key: (index: number) => [...values.keys()][index] ?? null,
  });
  vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  let handler: (message: unknown, sender: chrome.runtime.MessageSender, reply: (response: unknown) => void) => unknown = () => {};
  const sendMessage = vi.fn(async (_message: unknown) => {});
  vi.stubGlobal("chrome", { runtime: {
    id: "dummy-extension", getURL: (path: string) => `chrome-extension://dummy-extension/${path}`,
    sendMessage, onMessage: { addListener: (next: typeof handler) => { handler = next; }, removeListener: vi.fn() },
  } });
  const channel = { onmessage: undefined as undefined | ((event: { data: unknown }) => void), postMessage: vi.fn(), close: vi.fn() };
  vi.stubGlobal("BroadcastChannel", class { constructor() { return channel; } });
  const { createVaultRuntime } = await import("../src/offscreen/vault-runtime");
  const ensureReady = vi.fn(async () => {});
  const vault = createVaultRuntime(ensureReady);
  return { ...vault, ensureReady, sendMessage, channel, receive: (method: string, args: unknown[] = [], url = "dashboard.html") => {
    const reply = vi.fn();
    handler({ target: "offscreen", type: "vault-command", method, args },
      { id: "dummy-extension", url: `chrome-extension://dummy-extension/${url}` }, reply);
    return reply;
  } };
}

describe("offscreen vault runtime", () => {
  it("starts off with whenHidden polling enabled and creates no transport, node or application snapshot request", async () => {
    const vault = await runtime();
    try {
      expect(vault.controller.getView().mode).toBe("off");
      expect(createVaultCalls).toHaveLength(2);
      for (const options of createVaultCalls) {
        expect(options).toMatchObject({ poll: { whenHidden: true } });
      }
      await Promise.resolve();
      expect(transport).not.toHaveBeenCalled();
      expect(vault.ensureReady).not.toHaveBeenCalled();
      expect(vault.sendMessage.mock.calls.every(([message]) => (message as { type: string }).type === "vault-view")).toBe(true);
    } finally { vault.dispose(); }
  });

  it("serves public commands only to the dashboard and rejects secret runtime commands", async () => {
    const vault = await runtime();
    try {
      const view = vault.receive("getView");
      await vi.waitFor(() => expect(view).toHaveBeenCalledWith({ ok: true, value: expect.objectContaining({ mode: "off" }) }));
      const untrusted = vault.receive("enable", [], "other.html");
      expect(untrusted).not.toHaveBeenCalled();
      const secret = vault.receive("revealCode");
      expect(secret).toHaveBeenCalledWith({ ok: false, error: expect.any(String) });
      expect(vault.receive("configure", ["custom", "tc-jukebox"])).toHaveBeenCalledWith({ ok: false, error: expect.any(String) });
      expect(vault.controller.getView().mode).toBe("off");
    } finally { vault.dispose(); }
  });

  it("imports and reveals generated codes through the private document channel only", async () => {
    const vault = await runtime();
    try {
      const code = generateVaultCode();
      vault.channel.onmessage!({ data: { id: "dummy-import", method: "importCode", args: [code] } });
      expect(vault.channel.postMessage).toHaveBeenCalledWith({ id: "dummy-import", ok: true, value: true });
      vault.channel.onmessage!({ data: { id: "dummy-reveal", method: "revealCode", args: [] } });
      expect(vault.channel.postMessage).toHaveBeenCalledWith({ id: "dummy-reveal", ok: true, value: code });
      expect(JSON.stringify(vault.sendMessage.mock.calls)).not.toContain(code);
    } finally { vault.dispose(); }
    expect(vault.channel.close).toHaveBeenCalledOnce();
  });
});
