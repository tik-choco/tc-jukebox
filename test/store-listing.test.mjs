import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const manifest = JSON.parse(read("public/manifest.json"));
const listings = ["docs/store/LISTING.md", "docs/store/listing.en.md", "docs/store/listing.zh-CN.md"];

it.each(["ja", "en", "zh_CN"])("keeps the %s extension description within Chrome's 132-character limit", locale => {
  const { message } = JSON.parse(read(`public/_locales/${locale}/messages.json`)).extensionDescription;
  expect(message.trim().length).toBeGreaterThan(0);
  expect([...message].length).toBeLessThanOrEqual(132);
});

it.each(listings)("%s justifies every manifest permission and has reviewer notes", path => {
  const listing = read(path);
  const lines = listing.split(/\r?\n/).filter(line => line.startsWith("|"));
  for (const group of ["permissions", "host_permissions", "optional_host_permissions"]) {
    for (const permission of manifest[group] ?? []) {
      expect(lines.some(line => line.includes(`\`${permission}\``)), `${group}: ${permission}`).toBe(true);
    }
  }
  expect(listing).toMatch(/^## (審査メモ|Reviewer notes|审核说明)$/m);
});

it("links the English and Simplified Chinese listings from the store README", () => {
  const readme = read("docs/store/README.md");
  expect(readme).toContain("](listing.en.md)");
  expect(readme).toContain("](listing.zh-CN.md)");
});

it("keeps translated listings free of Japanese kana", () => {
  for (const path of ["docs/store/listing.en.md", "docs/store/listing.zh-CN.md"]) {
    expect(read(path), path).not.toMatch(/[\p{Script=Hiragana}\p{Script=Katakana}]/u);
  }
  expect(read("docs/store/listing.en.md")).not.toMatch(/\p{Script=Han}/u);
});
