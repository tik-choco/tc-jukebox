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
