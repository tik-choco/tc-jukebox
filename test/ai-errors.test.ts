import { MESSAGES_JA, type MistaiErrorCode } from "@tik-choco/mistai";
import { afterEach, expect, it, vi } from "vitest";
import en from "../public/_locales/en/messages.json";
import ja from "../public/_locales/ja/messages.json";
import zhCN from "../public/_locales/zh_CN/messages.json";
import { aiErrorFromCode, formatAiError, MISTL_ORIGIN_NOT_ALLOWED } from "../src/shared/ai-errors";

afterEach(() => vi.unstubAllGlobals());

it.each(Object.entries({ ja, en, zh_CN: zhCN }))("formats every error kind in %s", (locale, catalog) => {
  vi.stubGlobal("chrome", { i18n: { getUILanguage: () => locale } });
  for (const code of Object.keys(MESSAGES_JA.errors) as MistaiErrorCode[]) {
    const message = formatAiError(aiErrorFromCode(code));
    expect(message.trim(), code).not.toBe("");
    expect(message, code).toBe(catalog[`aiError_${code}`].message);
  }
  const originError = formatAiError(aiErrorFromCode(MISTL_ORIGIN_NOT_ALLOWED));
  expect(originError).toBe(catalog.aiError_MISTL_ORIGIN_NOT_ALLOWED.message
    .replace("$1", catalog.aiErrorExtensionOrigin.message));
  expect(formatAiError(aiErrorFromCode("AI_CONSENT_REQUIRED"))).toBe(catalog.aiError_AI_CONSENT_REQUIRED.message);
  expect(formatAiError(undefined)).toBe(catalog.aiErrorFallback.message);
});
