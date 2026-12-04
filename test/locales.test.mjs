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


// Existing text outside the translated UI includes search vocabulary, request
// prompts, stored metadata, and service errors. Keep the allowance per file so
// new UI files and all translated screens start with zero hard-coded text.
const existingJapanese = {
  "background/ai-queue.ts": 9,
  "background/ai-songs.ts": 15,
  "background/clear-data.ts": 1,
  "background/embed-referrer.ts": 1,
  "background/index.ts": 50,
  "core/features.ts": 25,
  "core/lexicon.ts": 3,
  "core/recommender.ts": 4,
  "core/tag-vocabulary-data.ts": 112,
  "offscreen/ai-composition-sse.ts": 2,
  "offscreen/ai-composition-transport.ts": 4,
  "offscreen/ai-composition.ts": 38,
  "offscreen/ai-song-cipher.ts": 2,
  "offscreen/ai-song-context.ts": 2,
  "offscreen/ai-song-delivery.ts": 1,
  "offscreen/ai-song-friends.ts": 1,
  "offscreen/ai-song-revisions.ts": 1,
  "offscreen/ai-song-rpc.ts": 8,
  "offscreen/ai-song-sharing.ts": 4,
  "offscreen/ai-song-store.ts": 4,
  "offscreen/ai-song-wire.ts": 1,
  "offscreen/friend-crypto.ts": 5,
  "offscreen/friend-invites.ts": 1,
  "offscreen/friend-network.ts": 1,
  "offscreen/friend-protocol.ts": 5,
  "offscreen/global-ai-preview.ts": 2,
  "offscreen/global-ai-songs.ts": 2,
  "offscreen/host.ts": 1,
  "offscreen/local-audio.ts": 4,
  "offscreen/offscreen.ts": 8,
  "shared/ai-song-prompt.ts": 13,
  "shared/ai-song-response.ts": 7,
  "shared/ai-songs.ts": 7,
  "shared/ai-tagging.ts": 9,
  "shared/friend-recommendations.ts": 2,
  "shared/metadata.ts": 3,
  "shared/storage.ts": 2,
  "shared/theme-colors.ts": 2,
  "shared/youtube.ts": 3
};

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
