import { createHash, generateKeyPairSync } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const keyFile = new URL("./dev-extension-key.txt", import.meta.url);

export function extensionIdFromKey(key) {
  const digest = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex");
  return digest.slice(0, 32).replace(/./g, (digit) => "abcdefghijklmnop"[Number.parseInt(digit, 16)]);
}

export async function loadDevExtensionKey() {
  try {
    return (await readFile(keyFile, "utf8")).trim();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const { publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
  });
  const key = publicKey.toString("base64");
  try {
    await writeFile(keyFile, key + "\n", { flag: "wx" });
    return key;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return (await readFile(keyFile, "utf8")).trim();
  }
}
