import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { adaptMistaiSettings } from "../scripts/mistai-settings-adapter.mjs";

const dist = "node_modules/@tik-choco/mistai/dist/";
const files = ["model-catalog.js", "preact/hooks.js", "preact/settings.js", "preact/SharingPanel.js"];

it("adapts only the reviewed mistai sources and leaves no localStorage writes in the replaced hooks", () => {
  for (const file of files) {
    const out = adaptMistaiSettings(readFileSync(dist + file, "utf8"), `/x/${dist}${file}`);
    expect(out, file).toEqual(expect.any(String));
  }
  const hooks = adaptMistaiSettings(readFileSync(dist + "preact/hooks.js", "utf8"), `/x/${dist}preact/hooks.js`);
  expect(hooks).not.toMatch(/saveLlmConfig\(|loadLlmConfig\(/);
});

it.each(files)("stops the build when %s differs from the reviewed source", file => {
  const changed = readFileSync(dist + file, "utf8") + "\nsaveLlmConfig(config);\n";
  expect(() => adaptMistaiSettings(changed, `/x/${dist}${file}`)).toThrow(/differs from the reviewed/);
});

it("ignores mistai files it does not replace", () => {
  expect(adaptMistaiSettings("export {}", `/x/${dist}llm-config.js`)).toBeUndefined();
});
