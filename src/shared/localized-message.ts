import en from "../../public/_locales/en/messages.json";
import ja from "../../public/_locales/ja/messages.json";
import zhCN from "../../public/_locales/zh_CN/messages.json";

export function localizedLanguage(): "ja" | "en" | "zh-CN" {
  const language = globalThis.chrome?.i18n?.getUILanguage?.().toLowerCase().replaceAll("_", "-");
  if (language === "zh" || language === "zh-cn" || language === "zh-hans" || language?.startsWith("zh-hans-")) {
    return "zh-CN";
  }
  if (language === "en" || language?.startsWith("en-")) return "en";
  return "ja";
}

const catalogs = { ja, en, "zh-CN": zhCN };
export type MessageKey = keyof typeof ja;

export function isMessageKey(value: unknown): value is MessageKey {
  return typeof value === "string" && Object.hasOwn(ja, value);
}

export function isLegacyDefaultDisplayName(value: unknown): boolean {
  return value === ja.defaultListenerName.message;
}

export class LocalizedError extends Error {
  constructor(readonly code: MessageKey, readonly params: readonly (string | number)[] = []) {
    super(localizedMessage(code, ...params));
    this.name = "LocalizedError";
  }
}

export function localizedError(code: MessageKey, ...params: (string | number)[]): LocalizedError {
  return new LocalizedError(code, params);
}

const LOCALIZED_ERROR_NAMES = new Set(["LocalizedError", "SpotifyApiError", "PlaylistReadError"]);

export function isLocalizedError(error: unknown): error is LocalizedError {
  if (error instanceof LocalizedError) return true;
  if (!(error instanceof Error) || !LOCALIZED_ERROR_NAMES.has(error.name)) return false;
  const candidate = error as { code?: unknown; params?: unknown };
  return isMessageKey(candidate.code) && (candidate.params === undefined || Array.isArray(candidate.params));
}

export function localizedMessage(key: MessageKey, ...values: (string | number)[]): string {
  const message = catalogs[localizedLanguage()][key].message;
  return values.length
    ? message.replace(/\$(\d+)/g, (placeholder, index) => String(values[Number(index) - 1] ?? placeholder))
    : message;
}
