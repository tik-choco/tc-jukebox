import { fromBase64url } from "@tik-choco/mistvault";

export function decodeBase64url(value: unknown): Uint8Array | undefined {
  if (typeof value !== "string") return undefined;
  try { return fromBase64url(value); } catch { return undefined; }
}
