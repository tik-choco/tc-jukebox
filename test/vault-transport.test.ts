import { beforeEach, expect, it, vi } from "vitest";
import type { MistVaultTransportOptions } from "@tik-choco/mistvault";

const mocks = vi.hoisted(() => ({ node: vi.fn(), ensureNode: vi.fn(), networkEnabled: vi.fn(), storageAdd: vi.fn(), storageGet: vi.fn(), join: vi.fn(), options: undefined as MistVaultTransportOptions | undefined }));
vi.mock("@tik-choco/mistvault", () => ({ createMistVaultTransport: (options: MistVaultTransportOptions) => {
  mocks.options = options;
  return { join: mocks.join };
} }));
vi.mock("@tik-choco/mistlib-web", () => ({ storage_add: mocks.storageAdd, storage_get: mocks.storageGet }));
vi.mock("@tik-choco/mistseed", () => ({ createSharedMistaiNode: mocks.node, ensureNode: mocks.ensureNode, networkEnabled: mocks.networkEnabled }));
import { createVaultTransport } from "../src/offscreen/vault-transport";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.networkEnabled.mockReturnValue(true);
  mocks.ensureNode.mockResolvedValue({});
  mocks.storageAdd.mockResolvedValue("dummy-cid");
  mocks.storageGet.mockResolvedValue(new Uint8Array([3, 1, 4]));
});

it("uses new shared handles and stores encrypted blobs under the name mistvault gives", async () => {
  const ready = vi.fn(async () => {});
  const initialize = vi.fn(async () => {});
  mocks.node.mockImplementation(() => ({ init: initialize }));
  const bytes = new Uint8Array([3, 1, 4]);
  mocks.storageGet.mockResolvedValue(bytes);
  createVaultTransport(ready);
  expect(mocks.node).not.toHaveBeenCalled();
  expect(mocks.ensureNode).not.toHaveBeenCalled();
  const options = mocks.options!;
  const first = options.createNode();
  const second = options.createNode();
  expect(first).not.toBe(second);
  expect(mocks.node).toHaveBeenCalledTimes(2);
  await first.init();
  expect(ready).toHaveBeenCalledOnce();
  expect(initialize).toHaveBeenCalledOnce();
  expect(await options.storageAdd("tc-escrow.bin", bytes)).toBe("dummy-cid");
  expect(mocks.storageAdd).toHaveBeenCalledExactlyOnceWith("tc-escrow.bin", bytes);
  expect(await options.storageGet("dummy-cid")).toBe(bytes);
  expect(mocks.storageGet).toHaveBeenCalledExactlyOnceWith("dummy-cid");
});

it("rejects GLOBAL as an escrow room even for an existing saved setting", async () => {
  const transport = createVaultTransport(async () => {});
  await expect(transport.join("tc-jukebox")).rejects.toThrow();
  expect(mocks.join).not.toHaveBeenCalled();
  await transport.join("dummy-vault-room");
  expect(mocks.join).toHaveBeenCalledExactlyOnceWith("dummy-vault-room");
});

const code = (value: string) => expect.objectContaining({ code: value });
const operations: [string, () => Promise<unknown>][] = [
  ["storageAdd", () => mocks.options!.storageAdd("tc-escrow.bin", new Uint8Array([1]))],
  ["storageGet", () => mocks.options!.storageGet("dummy-cid")],
];

it.each(operations)("%s waits for the node before touching storage", async (_name, run) => {
  let ready = () => {}, node = () => {};
  const ensureReady = vi.fn(() => new Promise<void>(resolve => { ready = resolve; }));
  mocks.ensureNode.mockImplementation(() => new Promise<void>(resolve => { node = resolve; }));
  createVaultTransport(ensureReady);
  const pending = run();
  await Promise.resolve();
  expect(mocks.ensureNode).not.toHaveBeenCalled();
  ready();
  await vi.waitFor(() => expect(mocks.ensureNode).toHaveBeenCalledOnce());
  expect(mocks.storageAdd).not.toHaveBeenCalled();
  expect(mocks.storageGet).not.toHaveBeenCalled();
  node();
  await pending;
  expect(mocks.storageAdd.mock.calls.length + mocks.storageGet.mock.calls.length).toBe(1);
});

it.each(operations)("%s reports unavailable storage and retries preparation on the next call", async (_name, run) => {
  const ready = vi.fn(async () => {});
  createVaultTransport(ready);
  ready.mockRejectedValueOnce(new Error("dummy-timeout"));
  await expect(run()).rejects.toEqual(code("vaultErrorStorageUnavailable"));
  mocks.ensureNode.mockRejectedValueOnce(new Error("dummy-init"));
  await expect(run()).rejects.toEqual(code("vaultErrorStorageUnavailable"));
  expect(mocks.storageAdd).not.toHaveBeenCalled();
  expect(mocks.storageGet).not.toHaveBeenCalled();
  await expect(run()).resolves.toBeDefined();
  expect(ready).toHaveBeenCalledTimes(3);
});

it.each(operations)("%s stays off storage while networking is disabled, including mid-wait", async (_name, run) => {
  createVaultTransport(async () => {});
  await run();
  mocks.storageAdd.mockClear(); mocks.storageGet.mockClear(); mocks.ensureNode.mockClear();
  mocks.networkEnabled.mockReturnValue(false);
  await expect(run()).rejects.toEqual(code("vaultErrorStorageUnavailable"));
  expect(mocks.ensureNode).not.toHaveBeenCalled();
  mocks.networkEnabled.mockReturnValue(true);
  mocks.ensureNode.mockImplementationOnce(async () => { mocks.networkEnabled.mockReturnValue(false); });
  await expect(run()).rejects.toEqual(code("vaultErrorStorageUnavailable"));
  expect(mocks.storageAdd).not.toHaveBeenCalled();
  expect(mocks.storageGet).not.toHaveBeenCalled();
});

it("reports a missing backup when the read fails or is empty, then recovers", async () => {
  createVaultTransport(async () => {});
  const get = () => mocks.options!.storageGet("dummy-cid");
  mocks.storageGet.mockRejectedValueOnce(new Error("not found"));
  await expect(get()).rejects.toEqual(code("vaultErrorBackupMissing"));
  mocks.storageGet.mockResolvedValueOnce(undefined);
  await expect(get()).rejects.toEqual(code("vaultErrorBackupMissing"));
  mocks.storageGet.mockResolvedValueOnce(new Uint8Array());
  await expect(get()).rejects.toEqual(code("vaultErrorBackupMissing"));
  await expect(get()).resolves.toEqual(new Uint8Array([3, 1, 4]));
});

it("passes a write failure through", async () => {
  createVaultTransport(async () => {});
  const failure = new Error("dummy-quota");
  mocks.storageAdd.mockRejectedValueOnce(failure);
  await expect(mocks.options!.storageAdd("tc-escrow.bin", new Uint8Array([1]))).rejects.toBe(failure);
});
