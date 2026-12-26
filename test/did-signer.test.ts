import { beforeEach, expect, it, vi } from "vitest";
import { createDidIdentity, signStringWithDidIdentity } from "@tik-choco/mistseed/identity";
import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { loadDidSigner } from "../src/offscreen/did-signer";

vi.mock("@tik-choco/mistlib-web", async load => ({
  ...await load<typeof import("@tik-choco/mistlib-web")>(), storage_add: vi.fn(), storage_get: vi.fn(),
}));
beforeEach(() => { vi.clearAllMocks(); });

function memoryStorage(entries: [string, string][] = []) {
  const values = new Map(entries);
  const storage: Storage = {
    get length() { return values.size; }, key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); }, clear: () => values.clear(),
  };
  return { storage, values };
}

it("保存済みの DID を変えず、同じ鍵で署名する", async () => {
  const saved = await createDidIdentity();
  const { storage, values } = memoryStorage([["tc-jukebox-did-identity-v1", JSON.stringify(saved)]]);
  const signer = await loadDidSigner(storage);
  expect(signer.did).toBe(saved.did);
  expect(await signStringWithDidIdentity(signer, "dummy payload")).toBe(await signStringWithDidIdentity(saved, "dummy payload"));
  expect(JSON.parse(values.get("tc-jukebox-did-identity-v1")!)).toEqual(saved);
});

it("新しい DID を保存して次回も使い、呼び出し元に秘密鍵を渡さない", async () => {
  const { storage, values } = memoryStorage();
  const signer = await loadDidSigner(storage);
  expect((await loadDidSigner(storage)).did).toBe(signer.did);
  const { privateKeyPkcs8 } = JSON.parse(values.get("tc-jukebox-did-identity-v1")!);
  expect(privateKeyPkcs8).toEqual(expect.any(String));
  expect(Object.keys(signer).sort()).toEqual(["did", "sign"]);
});

it("DID の作成と復元で、ピアが取得できる保存領域を使わない", async () => {
  const { storage, values } = memoryStorage();
  await loadDidSigner(storage);
  await loadDidSigner(storage);
  expect([...values.keys()]).toEqual(["tc-jukebox-did-identity-v1"]);
  expect(storage_add).not.toHaveBeenCalled();
  expect(storage_get).not.toHaveBeenCalled();
});

it("保存済みの DID を解釈できないときは、新しい DID で上書きしない", async () => {
  const saved = await createDidIdentity();
  for (const raw of ["", "{", JSON.stringify({ ...saved, privateKeyPkcs8: undefined })]) {
    const { storage, values } = memoryStorage([["tc-jukebox-did-identity-v1", raw]]);
    await expect(loadDidSigner(storage)).rejects.toThrow(/^Saved DID is unreadable$/);
    expect([...values]).toEqual([["tc-jukebox-did-identity-v1", raw]]);
  }
});

it("保存領域を読めないときは DID を作らず、読めるようになれば元の DID を使う", async () => {
  const saved = await createDidIdentity();
  const { storage, values } = memoryStorage([["tc-jukebox-did-identity-v1", JSON.stringify(saved)]]);
  const read = vi.spyOn(storage, "getItem").mockImplementation(() => { throw new Error("read failed"); });
  await expect(loadDidSigner(storage)).rejects.toThrow("read failed");
  expect(JSON.parse(values.get("tc-jukebox-did-identity-v1")!)).toEqual(saved);
  read.mockRestore();
  expect((await loadDidSigner(storage)).did).toBe(saved.did);
});
