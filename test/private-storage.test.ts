import { afterEach, expect, it, vi } from "vitest";
import { FriendNetwork } from "../src/offscreen/friend-network";
import { createDidIdentity } from "@tik-choco/mistseed/identity";
import type { DidSigner } from "@tik-choco/mistseed/identity";
import * as protocol from "../src/offscreen/friend-protocol";
import { createPrivateStorage } from "../src/offscreen/private-storage";
import { createVaultParts } from "../src/offscreen/vault-parts";

function memoryStorage() {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() { return values.size; }, key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); }, clear: () => values.clear(),
  };
  return { storage, values };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("消去後に招待作成が完了しても招待リンクと秘密データを再保存しない", async () => {
  const { storage, values } = memoryStorage();
  const persistence = createPrivateStorage(storage);
  let finish!: (invite: protocol.FriendInvite) => void;
  const creating = new Promise<protocol.FriendInvite>(resolve => { finish = resolve; });
  const create = vi.spyOn(protocol, "createInvite").mockReturnValue(creating);
  const manager = { ensureReady: async () => {}, subscribe: vi.fn(() => () => {}),
    acquire: vi.fn(() => ({ ready: Promise.resolve(), release: vi.fn() })) };
  const node = { sendMessage: vi.fn(), updatePosition: vi.fn() };
  const identity = { did: "did:key:dummy" } as DidSigner;
  const network = new FriendNetwork(node, manager, identity, "dummy-peer", persistence.storage, vi.fn());
  await network.start();
  try {
    const operation = network.command({ type: "create", name: "dummy" });
    await Promise.resolve();
    expect(create).toHaveBeenCalledOnce();
    persistence.invalidate();
    network.stop();
    storage.clear();
    finish({ v: 1, did: identity.did, name: "dummy", secret: "dummy-secret", exp: Date.now() + 60_000,
      proof: "dummy-proof" } as unknown as protocol.FriendInvite);
    await operation;
    expect(values.size).toBe(0);
    expect(manager.acquire).not.toHaveBeenCalled();
  } finally { network.stop(); }
});

it("消去中にハッシュ計算が完了しても保管庫の IndexedDB を開かない", async () => {
  const persistence = createPrivateStorage(memoryStorage().storage);
  const open = vi.fn();
  let finish!: (hash: ArrayBuffer) => void;
  vi.spyOn(crypto.subtle, "digest").mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const parts = createVaultParts(undefined, { open } as unknown as IDBFactory, persistence.isCurrent);
  const writing = parts.put(new Uint8Array([1, 2, 3]));
  persistence.invalidate();
  finish(new ArrayBuffer(32));
  await expect(writing).rejects.toThrow("Vault storage was cleared");
  expect(open).not.toHaveBeenCalled();
});

it("消去開始時に DID・フレンド・保管庫の保持済み保存ハンドルを無効にする", async () => {
  vi.resetModules();
  const { storage, values } = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  const lateWrites: (() => void)[] = [];
  const clear = vi.fn(async () => {});
  const clearGlobalAi = vi.fn();
  const startFriends = vi.fn(async () => {});
  vi.doMock("../src/offscreen/friend-network", () => ({ FriendNetwork: class {
    constructor(...args: unknown[]) {
      const captured = args[4] as Storage;
      lateWrites.push(() => captured.setItem("dummy-invite", "dummy-secret"));
    }
    start = startFriends; clear = clear; stop = vi.fn(); publish = vi.fn(); setSongSharing = vi.fn();
  } }));
  vi.doMock("../src/offscreen/vault-runtime", () => ({ createVaultRuntime:
    (_ready: unknown, persistence: ReturnType<typeof createPrivateStorage>) => {
      lateWrites.push(() => persistence.storage.setItem("dummy-vault-key", "dummy-secret"));
      return { controller: { getView: () => ({ mode: "off" }) }, dispose: vi.fn() };
    } }));
  vi.doMock("@tik-choco/mistlib", () => ({ default: async () => {} }));
  const node = { joinRoomAsync: async () => {}, leaveRoom: vi.fn() };
  vi.doMock("@tik-choco/mistseed", () => ({
    configureNode: vi.fn(), currentNodeId: () => "dummy-node", ensureNode: async () => node,
    ensureSharedDidIdentity: async ({ storage }: { storage: Storage }) => {
      lateWrites.push(() => storage.setItem("dummy-did-key", "dummy-secret"));
      return createDidIdentity();
    },
    setNetworkEnabled: vi.fn(),
  }));
  vi.doMock("../src/offscreen/host", () => ({
    deadline: (pending: Promise<unknown>) => pending, retryDelay: () => 1000, sharedRooms: {},
    OffscreenHost: class {
      start = async () => {}; publish = vi.fn(); stop = vi.fn();
      globalAi = { catalog: [], clear: clearGlobalAi, cancelPreview: vi.fn() };
    },
  }));
  vi.doMock("../src/offscreen/relays", () => ({
    resolveRelaySignaling: async () => ({ mode: "nostr_auto", nostr: { relays: [] } }),
  }));
  let receive!: (message: unknown, sender: unknown, reply: (value: unknown) => void) => void;
  vi.stubGlobal("chrome", { runtime: { id: "dummy", getURL: (path: string) => path,
    sendMessage: async () => {}, onMessage: { addListener: (handler: typeof receive) => { receive = handler; } } } });
  vi.stubGlobal("navigator", { locks: { request: async (_name: string, _options: object, handler: (lock: object) => Promise<void>) => handler({}) } });
  vi.stubGlobal("window", { addEventListener: vi.fn() });
  await import("../src/offscreen/offscreen");
  receive({ target: "offscreen", type: "publish", nodeId: "dummy-node" }, { id: "dummy" }, vi.fn());
  await vi.waitFor(() => expect(startFriends).toHaveBeenCalledOnce());
  expect(lateWrites).toHaveLength(3);
  lateWrites.forEach(write => write());
  expect(values.size).toBe(3);
  const reply = vi.fn();
  receive({ target: "offscreen", type: "friend-clear" }, { id: "dummy" }, reply);
  // An operation may finish while teardown is still awaiting its queue.
  storage.clear();
  lateWrites.forEach(write => write());
  expect(values.size).toBe(0);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
  expect(clearGlobalAi).toHaveBeenCalledOnce();
  lateWrites.forEach(write => write());
  expect(values.size).toBe(0);
});
