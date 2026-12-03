import en from "../../public/_locales/en/messages.json";
import ja from "../../public/_locales/ja/messages.json";
import zhCN from "../../public/_locales/zh_CN/messages.json";

export function onboardingMessage(key: Extract<keyof typeof ja, `onboarding${string}`>): string {
  const language = globalThis.chrome?.i18n?.getUILanguage?.().toLowerCase().replaceAll("_", "-");
  if (language === "zh" || language === "zh-cn" || language === "zh-hans" || language?.startsWith("zh-hans-")) {
    return zhCN[key].message;
  }
  if (language === "en" || language?.startsWith("en-")) return en[key].message;
  return ja[key].message;
}
