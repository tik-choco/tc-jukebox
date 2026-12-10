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

export function localizedMessage(key: MessageKey, ...values: (string | number)[]): string {
  const message = catalogs[localizedLanguage()][key].message;
  return values.length
    ? message.replace(/\$(\d+)/g, (placeholder, index) => String(values[Number(index) - 1] ?? placeholder))
    : message;
}
