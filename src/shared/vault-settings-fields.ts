import type { Settings } from "./storage";

export const VAULT_SETTING_FIELDS = [
  { key: "overlayEnabled", label: "ミニプレーヤーの表示" },
  { key: "overlayHiddenSites", label: "ミニプレーヤーの非表示サイト" },
  { key: "showDeveloperInfo", label: "開発者情報の表示" },
] as const;

export type VaultSettings = Pick<Settings, typeof VAULT_SETTING_FIELDS[number]["key"]>;

export function portableVaultSettings(settings: VaultSettings): VaultSettings {
  return Object.fromEntries(VAULT_SETTING_FIELDS.map(({ key }) => [key,
    key === "overlayHiddenSites" ? [...settings[key]] : settings[key],
  ])) as VaultSettings;
}
