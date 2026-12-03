import { describe, expect, it } from "vitest";
import { CONSENT_VERSION } from "../src/shared/consent";
import type { Consent } from "../src/shared/consent";
import { globalConnectionState } from "../src/shared/global-connection";

const consent: Consent = {
  version: CONSENT_VERSION, global: "receive", decidedAt: 1_000, autoImport: false, allSites: false,
};

describe("GLOBAL connection state", () => {
  it("hides the notice when consent is missing or GLOBAL participation is off", () => {
    for (const network of ["offline", "connecting", "online", "error"] as const) {
      expect(globalConnectionState(undefined, network, 1_000, 50_000)).toBe("not-participating");
      expect(globalConnectionState({ ...consent, global: "off" }, network, 1_000, 50_000)).toBe("not-participating");
    }
  });

  it.each(["receive", "share"] as const)("waits up to 30 seconds in %s mode", global => {
    const settings = { ...consent, global };
    expect(globalConnectionState(settings, "offline", 5_000, 5_000)).toBe("connecting");
    expect(globalConnectionState(settings, "connecting", 5_000, 34_999)).toBe("connecting");
    expect(globalConnectionState(settings, "connecting", 5_000, 35_000)).toBe("failed-or-stalled");
  });

  it("reports a failure immediately, resumes connecting on retry, and clears on success", () => {
    expect(globalConnectionState(consent, "error", 1_000, 2_000)).toBe("failed-or-stalled");
    expect(globalConnectionState(consent, "connecting", 3_000, 3_000)).toBe("connecting");
    expect(globalConnectionState(consent, "online", 3_000, 40_000)).toBe("connected");
  });

  it("starts waiting again when an established connection is lost", () => {
    expect(globalConnectionState(consent, "online", undefined, 50_000)).toBe("connected");
    expect(globalConnectionState(consent, "offline", 51_000, 51_000)).toBe("connecting");
    expect(globalConnectionState(consent, "offline", 51_000, 81_000)).toBe("failed-or-stalled");
  });

  it("uses the consent time for older stored state without a connection timestamp", () => {
    expect(globalConnectionState(consent, "connecting", undefined, 31_000)).toBe("failed-or-stalled");
  });
});
