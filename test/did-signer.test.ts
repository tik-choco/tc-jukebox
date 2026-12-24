import { expect, it } from "vitest";
import { createDidIdentity, signStringWithDidIdentity } from "@tik-choco/mistseed/identity";
import { loadDidSigner } from "../src/offscreen/did-signer";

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
