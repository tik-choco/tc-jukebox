import { beforeEach, expect, it, vi } from "vitest";
import type { MistVaultTransportOptions } from "@tik-choco/mistvault";

const mocks = vi.hoisted(() => ({ node: vi.fn(), backend: vi.fn(), join: vi.fn(), options: undefined as MistVaultTransportOptions | undefined }));
vi.mock("@tik-choco/mistvault", () => ({ createMistVaultTransport: (options: MistVaultTransportOptions) => {
  mocks.options = options;
  return { join: mocks.join };
} }));
vi.mock("@tik-choco/mistseed", () => ({ createSharedMistaiNode: mocks.node, nodeStorageBackend: mocks.backend }));
import { createVaultTransport } from "../src/offscreen/vault-transport";

beforeEach(() => { vi.clearAllMocks(); });

it("uses new shared handles and routes encrypted blobs through shared node storage", async () => {
  const ready = vi.fn(async () => {});
  const initialize = vi.fn(async () => {});
  mocks.node.mockImplementation(() => ({ init: initialize }));
  const bytes = new Uint8Array([3, 1, 4]);
  const store = vi.fn(async () => "dummy-cid");
  const retrieve = vi.fn(async () => bytes);
  mocks.backend.mockResolvedValue({ store, retrieve });
  createVaultTransport(ready);
  expect(mocks.node).not.toHaveBeenCalled();
  expect(mocks.backend).not.toHaveBeenCalled();
  const options = mocks.options!;
  const first = options.createNode();
  const second = options.createNode();
  expect(first).not.toBe(second);
  expect(mocks.node).toHaveBeenCalledTimes(2);
  await first.init();
  expect(ready).toHaveBeenCalledOnce();
  expect(initialize).toHaveBeenCalledOnce();
  expect(await options.storageAdd("dummy-name", bytes)).toBe("dummy-cid");
  expect(store).toHaveBeenCalledExactlyOnceWith(bytes);
  expect(await options.storageGet("dummy-cid")).toBe(bytes);
  expect(retrieve).toHaveBeenCalledExactlyOnceWith("dummy-cid");
  expect(mocks.backend).toHaveBeenCalledOnce();
});

it("rejects GLOBAL as an escrow room even for an existing saved setting", async () => {
  const transport = createVaultTransport(async () => {});
  await expect(transport.join("tc-jukebox")).rejects.toThrow();
  expect(mocks.join).not.toHaveBeenCalled();
  await transport.join("dummy-vault-room");
  expect(mocks.join).toHaveBeenCalledExactlyOnceWith("dummy-vault-room");
});
