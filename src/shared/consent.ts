export const CONSENT_VERSION = 1;

export type GlobalMode = "off" | "receive" | "share";

export interface Consent {
  version: number;
  decidedAt: number;
  global: GlobalMode;
  autoImport: boolean;
  allSites: boolean;
}

export interface ConsentUpdate {
  type: "consent-update";
  global: GlobalMode;
  autoImport: boolean;
  allSites: boolean;
  shareLibrary?: "all" | "selected";
}

export function isGlobalMode(value: unknown): value is GlobalMode {
  return value === "off" || value === "receive" || value === "share";
}

/** GLOBAL recommendations may be used only while the listener has consented to receive them. */
export function recommendationsAllowed(consent: Consent | undefined): boolean {
  return !!consent && consent.global !== "off";
}

export function currentConsent(value: unknown): Consent | undefined {
  if (!value || typeof value !== "object") return;
  const consent = value as Partial<Consent>;
  if (consent.version === CONSENT_VERSION && Number.isFinite(consent.decidedAt) && isGlobalMode(consent.global)
    && typeof consent.autoImport === "boolean" && typeof consent.allSites === "boolean") return consent as Consent;
}
