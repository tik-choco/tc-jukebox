import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import ts from "typescript";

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

it.each(locales)("%s has no ambiguous numeric Chrome i18n placeholders", locale => {
  for (const [key, entry] of Object.entries(messages[locale])) {
    // Chrome reads $1$ as a named placeholder, even inside adjacent $1$2 substitutions.
    expect(entry.message, `${locale}.${key}`).not.toMatch(/\$\d+\$/);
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


// Existing text outside the translated UI includes search vocabulary, AI
// prompt instructions, theme ID defaults, and legacy friend track prefix. Keep
// the allowance per file so background, offscreen, UI, and non-allowlisted shared
// files remain completely free of hard-coded Japanese literals.
const existingJapanese = {
  "core/features.ts": 25,
  "core/lexicon.ts": 3,
  "core/tag-vocabulary-data.ts": 112,
  "shared/ai-songs.ts": 2,
  "shared/ai-tagging.ts": 7,
  "shared/metadata.ts": 2,
  "shared/theme-colors.ts": 2,
};

it("keeps every err* locale key translated and placeholder-aligned across locales", () => {
  const errKeys = Object.keys(messages.ja).filter(key => key.startsWith("err"));
  expect(errKeys.length).toBeGreaterThan(0);
  for (const key of errKeys) {
    expect(messages.en[key]?.message, `en.${key}`).not.toMatch(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u);
    expect(messages.zh_CN[key]?.message, `zh_CN.${key}`).not.toMatch(/[\p{Script=Hiragana}\p{Script=Katakana}]/u);
    expect(messages.en[key].message.match(/\$\d+/g), `en.${key} placeholders`)
      .toEqual(messages.ja[key].message.match(/\$\d+/g));
    expect(messages.zh_CN[key].message.match(/\$\d+/g), `zh_CN.${key} placeholders`)
      .toEqual(messages.ja[key].message.match(/\$\d+/g));
  }
});

it("rejects hard-coded Japanese in translated screens and new Japanese literals elsewhere", () => {
  const root = new URL("../src/", import.meta.url);
  const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
  const failures = [];

  for (const file of readdirSync(root, { recursive: true }).sort()) {
    if (!/\.tsx?$/.test(file) || file.split(/[\\/]/).includes("_locales")) continue;
    const source = ts.createSourceFile(file, readFileSync(new URL(file, root), "utf8"), ts.ScriptTarget.Latest);
    const lines = [];
    const visit = node => {
      // AST text includes strings, template fragments, JSX text and identifiers,
      // while comments and trivia are excluded.
      if (node !== source && typeof node.text === "string" && japanese.test(node.text)) {
        lines.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    // The baseline uses POSIX separators; readdirSync returns backslashes on Windows.
    const key = file.replaceAll("\\", "/");
    if (lines.length > (existingJapanese[key] ?? 0)) {
      failures.push(`${key}: ${lines.join(", ")}`);
    }
  }

  expect(failures).toEqual([]);
});
