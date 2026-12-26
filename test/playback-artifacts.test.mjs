import { expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";

it("ships no page playback files or web-accessible extension frames", () => {
  const manifest = JSON.parse(readFileSync("public/manifest.json", "utf8"));
  expect(manifest).not.toHaveProperty("web_accessible_resources");
  expect(manifest.content_scripts.flatMap(script => script.js)).not.toContain("youtube.js");
  expect(manifest.permissions).not.toContain("tabs");
  for (const path of ["src/background/overlay-output.ts", "src/content/overlay-video.ts", "public/embed-frame.html", "src/embed-frame", "src/shared/overlay-frame.ts", "src/shared/in-page-consent.ts"]) {
    expect(existsSync(path), path).toBe(false);
  }
});
