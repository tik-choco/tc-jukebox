import { expect, it, vi } from "vitest";
import { deleteExtensionDatabases } from "../src/background/clear-data";

function databaseFactory(names: string[], blocked = false) {
  const stored = new Set(names);
  const deleteDatabase = vi.fn((name: string) => {
    const request = {} as IDBOpenDBRequest;
    queueMicrotask(() => {
      if (blocked) request.onblocked?.({} as IDBVersionChangeEvent);
      else {
        stored.delete(name);
        request.onsuccess?.({} as Event);
      }
    });
    return request;
  });
  const factory = {
    databases: vi.fn(async () => [...stored].map(name => ({ name, version: 1 }))), deleteDatabase,
  } as unknown as IDBFactory;
  return { factory, stored, deleteDatabase };
}

it("empties every extension-origin IndexedDB database including vault parts", async () => {
  const { factory, stored, deleteDatabase } = databaseFactory(["tc-jukebox-parts", "fixture-other-database"]);
  await deleteExtensionDatabases(factory);
  expect(stored.size).toBe(0);
  expect(deleteDatabase.mock.calls.map(([name]) => name).sort()).toEqual(["fixture-other-database", "tc-jukebox-parts"]);
});

it("attempts the known vault database even when discovery returns no databases", async () => {
  const { factory, deleteDatabase } = databaseFactory([]);
  await deleteExtensionDatabases(factory);
  expect(deleteDatabase).toHaveBeenCalledExactlyOnceWith("tc-jukebox-parts");
});

it("reports blocked database deletion instead of confirming complete erasure", async () => {
  const { factory, stored } = databaseFactory(["tc-jukebox-parts"], true);
  await expect(deleteExtensionDatabases(factory)).rejects.toThrow("errClearDataBlocked");
  expect(stored.has("tc-jukebox-parts")).toBe(true);
});
