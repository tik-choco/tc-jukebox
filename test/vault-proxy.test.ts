import { expect, it, vi } from "vitest";
import type { VaultView } from "@tik-choco/mistvault";
import { createVaultProxy } from "../src/dashboard/vault-proxy";

const initial: VaultView = {
  mode: "off", appEnabled: true, room: "", autoRoom: "", hasCode: false,
  status: "off", savedAt: 0, restoredAt: 0, lastSeq: 0,
  parts: { stored: 0, pending: 0, omitted: 0 },
};

function fixture() {
  let receive: (message: unknown, sender: chrome.runtime.MessageSender) => void = () => undefined;
  const removeListener = vi.fn();
  const channelMessages: { id: string; method: string; args: unknown[] }[] = [];
  const close = vi.fn();
  const openChannel = vi.fn(() => {
    const channel = {
      onmessage: null as ((event: { data: unknown }) => void) | null, close,
      postMessage(request: typeof channelMessages[number]) {
        channelMessages.push(request);
        queueMicrotask(() => channel.onmessage?.({ data: {
          id: request.id, ok: true, value: request.method === "revealCode" ? "dummy-generated-in-memory" : true,
        } }));
      },
    };
    return channel as unknown as BroadcastChannel;
  });
  const sendMessage = vi.fn(async ({ method }: { method: string }) => ({
    ok: true, value: method === "getView" ? initial : method === "revealCode" ? "dummy-generated-in-memory" : true,
  }));
  const runtime = {
    id: "dummy-extension", getURL: (path: string) => `chrome-extension://dummy-extension/${path}`, sendMessage,
    onMessage: { addListener: (callback: typeof receive) => { receive = callback; }, removeListener },
  };
  const proxy = createVaultProxy(runtime as unknown as typeof chrome.runtime, openChannel);
  return { proxy, sendMessage, removeListener, channelMessages, close, openChannel, receive: (message: unknown, url = runtime.getURL("offscreen.html")) => receive(message, { id: runtime.id, url }) };
}

it("does no work until refreshed and starts with an off view", () => {
  const { proxy, sendMessage } = fixture();
  expect(proxy.getView().mode).toBe("off");
  expect(sendMessage).not.toHaveBeenCalled();
  proxy.dispose();
});

it("relays every operation directly to offscreen and refreshes mutation views", async () => {
  const { proxy, sendMessage } = fixture();
  await proxy.refresh();
  await proxy.enable();
  await proxy.disable();
  await proxy.setAppEnabled(true);
  await proxy.configure("custom", "dummy-room");
  await proxy.configure("auto");
  await proxy.saveNow();
  await proxy.restoreNow();
  const calls = sendMessage.mock.calls.map(([message]) => message as { target?: string; type?: string; method: string; args?: unknown[] });
  expect(calls.every(message => message.target === "offscreen" && message.type === "vault-command")).toBe(true);
  expect(calls.filter(message => message.method !== "getView").map(message => [message.method, message.args])).toEqual([
    ["enable", []], ["disable", []], ["setAppEnabled", [true]],
    ["configure", ["custom", "dummy-room"]], ["configure", ["auto"]],
    ["saveNow", []], ["restoreNow", []],
  ]);
  expect(proxy.getView()).toEqual(initial);
  proxy.dispose();
});

it("reveals a code only on an explicit call and keeps it out of observable views", async () => {
  const { proxy, sendMessage, channelMessages, close } = fixture();
  const subscriber = vi.fn();
  proxy.subscribe(subscriber);
  await proxy.refresh();
  expect(sendMessage.mock.calls.some(([message]) => message.method === "revealCode")).toBe(false);
  expect(await proxy.revealCode()).toBe("dummy-generated-in-memory");
  expect(await proxy.importCode("dummy-generated-in-memory")).toBe(true);
  expect(channelMessages.map(request => request.method)).toEqual(["revealCode", "importCode"]);
  expect(JSON.stringify(sendMessage.mock.calls)).not.toContain("dummy-generated-in-memory");
  expect(close).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(proxy.getView())).not.toContain("dummy-generated-in-memory");
  expect(JSON.stringify(subscriber.mock.calls)).not.toContain("dummy-generated-in-memory");
  proxy.dispose();
});

it("accepts offscreen views and rejects unrelated senders, then detaches on disposal", async () => {
  const { proxy, receive, removeListener } = fixture();
  const subscriber = vi.fn();
  const unsubscribe = proxy.subscribe(subscriber);
  const next = { ...initial, status: "saved", savedAt: 12 };
  receive({ target: "dashboard", type: "vault-view", view: next }, "chrome-extension://dummy-extension/unrelated.html");
  expect(subscriber).not.toHaveBeenCalled();
  receive({ target: "dashboard", type: "vault-view", view: next });
  expect(subscriber).toHaveBeenCalledWith(next);
  unsubscribe();
  receive({ target: "dashboard", type: "vault-view", view: initial });
  expect(subscriber).toHaveBeenCalledTimes(1);
  proxy.dispose();
  expect(removeListener).toHaveBeenCalledOnce();
  await expect(proxy.saveNow()).rejects.toThrow("閉じられています");
});

it("reports missing or failed responses without claiming success", async () => {
  const { proxy, sendMessage } = fixture();
  sendMessage.mockResolvedValueOnce({ ok: false, error: "dummy operation failed" } as never);
  await expect(proxy.restoreNow()).rejects.toThrow("dummy operation failed");
  sendMessage.mockResolvedValueOnce(undefined as never);
  await expect(proxy.refresh()).rejects.toThrow("保管庫に接続できません");
  proxy.dispose();
});
