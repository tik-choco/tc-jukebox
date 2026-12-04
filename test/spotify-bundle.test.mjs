import { build } from "esbuild";
import { expect, it } from "vitest";

it("ships Spotify link handling without fetching or parsing Spotify pages", async () => {
  const { outputFiles } = await build({
    entryPoints: ["src/background/index.ts", "src/content/overlay.ts"],
    bundle: true,
    format: "esm",
    outdir: "dist",
    write: false,
    target: "chrome120",
  });

  for (const output of outputFiles) {
    expect(output.text).not.toContain("__NEXT_DATA__");
    expect(output.text).not.toMatch(/open\.spotify\.com\/embed|(?:diagnosticFetch|fetch)\(\s*["'`]https?:\/\/open\.spotify\.com/);
  }
});
