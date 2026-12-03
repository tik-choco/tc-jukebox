import { expect, it } from "vitest";
import { readFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8"));

it("limits page access to supported music sites and omits dynamic injection", () => {
  const overlay = manifest.content_scripts.find(script => script.js.includes("overlay.js"));
  expect(overlay.matches).toHaveLength(7);
  expect(overlay.matches).toContain("https://www.youtube.com/*");
  for (const pattern of [...manifest.host_permissions, ...manifest.content_scripts.flatMap(script => script.matches)]) {
    expect(pattern).toMatch(/^https?:\/\/[^*/]+\//);
  }
  expect(manifest.optional_host_permissions).not.toContain("<all_urls>");
  expect(manifest.permissions).not.toContain("scripting");
  expect(manifest.permissions).not.toContain("tabs");
});
