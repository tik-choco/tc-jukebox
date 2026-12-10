import { localizedMessage as t } from "./localized-message";
import type { Settings } from "./storage";

export const VAULT_SETTING_FIELDS = [
  { key: "overlayEnabled", get label() { return t("vaultSettingsFieldsShowMiniPlayer"); } },
  { key: "overlayHiddenSites", get label() { return t("vaultSettingsFieldsSitesWithMiniPlayerHidden"); } },
  { key: "showDeveloperInfo", get label() { return t("vaultSettingsFieldsShowDeveloperInformation"); } },
] as const;

export type VaultSettings = Pick<Settings, typeof VAULT_SETTING_FIELDS[number]["key"]>;

export function portableVaultSettings(settings: VaultSettings): VaultSettings {
  return Object.fromEntries(VAULT_SETTING_FIELDS.map(({ key }) => [key,
    key === "overlayHiddenSites" ? [...settings[key]] : settings[key],
  ])) as VaultSettings;
}
