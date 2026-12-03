import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const locales = ["ja", "en", "zh_CN"];
const messages = Object.fromEntries(locales.map(locale => [
  locale,
  JSON.parse(readFileSync(new URL(`../public/_locales/${locale}/messages.json`, import.meta.url), "utf8")),
]));

it.each(locales)("%s has all the Japanese locale keys and non-blank messages", locale => {
  expect(Object.keys(messages[locale]).sort()).toEqual(Object.keys(messages.ja).sort());

  for (const [key, entry] of Object.entries(messages[locale])) {
    expect(typeof entry?.message === "string" && entry.message.trim().length > 0, `${locale}.${key}`).toBe(true);
  }
});

it("keeps popup text in the locale catalogs", () => {
  const keys = new Set();
  for (const file of ["popup/main.tsx", "popup/overlay-visibility.tsx", "popup/volume.tsx", "shared/playlist-picker.ts"]) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    expect(source, file).not.toMatch(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u);
    for (const [, key] of source.matchAll(/"((?:popup|playlistPicker)[A-Z]\w*)"/g)) keys.add(key);
  }

  expect(keys.size).toBeGreaterThan(0);
  for (const locale of locales) {
    for (const key of keys) {
      expect(messages[locale][key]?.message, `${locale}.${key}`).toBeTruthy();
      expect(messages[locale][key].message.match(/\$\d+/g), `${locale}.${key} placeholders`)
        .toEqual(messages.ja[key].message.match(/\$\d+/g));
    }
  }
});

it("keeps the About and Lyrics settings text in the locale catalogs", () => {
  for (const [file, prefix] of [["dashboard/about.tsx", "about"], ["dashboard/lyrics-settings.tsx", "lyrics"]]) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    expect(source, file).not.toMatch(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u);
    const keys = Array.from(source.matchAll(new RegExp(`t\\("(${prefix}[A-Z]\\w*)"\\)`, "g")), ([, key]) => key);
    expect(keys.length, file).toBeGreaterThan(0);
    for (const key of keys) {
      expect(messages.en[key]?.message, `en.${key}`).not.toMatch(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u);
      expect(messages.zh_CN[key]?.message, `zh_CN.${key}`).not.toMatch(/[\p{Script=Hiragana}\p{Script=Katakana}]/u);
      expect(messages.zh_CN[key].message, `zh_CN.${key}`).not.toBe(messages.ja[key].message);
    }
  }
});

it("has translated messages for every onboarding key", () => {
  const source = readFileSync(new URL("../src/dashboard/onboarding.tsx", import.meta.url), "utf8");
  const keys = new Set(Array.from(source.matchAll(/"(onboarding[A-Z]\w*)"/g), ([, key]) => key));

  expect(keys.size).toBeGreaterThan(0);
  for (const key of keys) {
    for (const locale of locales) {
      expect(messages[locale][key]?.message, `${locale}.${key}`).toBeTruthy();
    }

    const japanese = messages.ja[key].message;
    const english = messages.en[key].message;
    const chinese = messages.zh_CN[key].message;
    expect(english, `en.${key}`).not.toBe(japanese);
    expect(english, `en.${key}`).not.toMatch(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u);
    expect(chinese, `zh_CN.${key}`).not.toBe(japanese);
    expect(chinese, `zh_CN.${key}`).not.toMatch(/[\p{Script=Hiragana}\p{Script=Katakana}]/u);
  }
});
