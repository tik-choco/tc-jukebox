import type { Consent } from "./consent";
import type { NetworkStatus } from "./messages";

export const GLOBAL_CONNECTION_TIMEOUT_MS = 30_000;

export type GlobalConnectionState = "not-participating" | "connecting" | "connected" | "failed-or-stalled";

export function globalConnectionState(
  consent: Consent | undefined,
  network: NetworkStatus,
  connectingSince: number | undefined,
  now: number,
): GlobalConnectionState {
  if (!consent || consent.global === "off") return "not-participating";
  if (network === "online") return "connected";
  if (network === "error" || now - (connectingSince ?? consent.decidedAt) >= GLOBAL_CONNECTION_TIMEOUT_MS) {
    return "failed-or-stalled";
  }
  return "connecting";
}
