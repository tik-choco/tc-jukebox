import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { extensionIdFromKey } from "../scripts/dev-extension-key.mjs";

test("開発用公開鍵から固定の拡張機能 ID を求める", () => {
  const key = readFileSync(new URL("../scripts/dev-extension-key.txt", import.meta.url), "utf8").trim();
  // DER の SHA-256 の先頭 16 バイトを PowerShell で独立に検算した値。
  expect(extensionIdFromKey(key)).toBe("cchepdchomekhaciimneaklbbkkjcghi");
});
