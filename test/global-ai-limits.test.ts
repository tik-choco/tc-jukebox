import { describe, expect, it } from "vitest";
import { GlobalAiLimits } from "../src/offscreen/global-ai-limits";
const MIB = 1024 * 1024;
describe("anonymous delivery budget", () => {
  it("limits active receivers to two and expires abandoned transfers", () => {
    let now = 0;
    const limits = new GlobalAiLimits(() => now);
    expect(limits.allow("a", "song", 1)).toBe(true);
    expect(limits.allow("b", "song", 1)).toBe(true);
    expect(limits.allow("c", "song", 1)).toBe(false);
    expect(limits.allow("a", "other", 1)).toBe(false);
    limits.finish("a");
    expect(limits.allow("c", "song", 1)).toBe(true);
    now = 60_001;
    expect(limits.allow("d", "song", 1)).toBe(true);
  });
  it("caps per-peer bytes at three maximum songs and total at 96 MiB per rolling hour", () => {
    let now = 0;
    const limits = new GlobalAiLimits(() => now);
    for (const peer of ["a", "b"]) {
      expect(limits.allow(peer, "song", 36 * MIB)).toBe(true);
      expect(limits.allow(peer, "song", 1)).toBe(false);
      limits.finish(peer);
    }
    expect(limits.allow("c", "song", 24 * MIB)).toBe(true);
    expect(limits.allow("c", "song", 1)).toBe(false);
    now = 3_600_000;
    expect(limits.allow("a", "song", 36 * MIB)).toBe(true);
  });
});
