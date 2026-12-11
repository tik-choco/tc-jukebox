import { localizedError } from "./localized-message";
import { emptyRadioStations, mergeRadioStations } from "./radio-stations";
import type { RadioStationStore } from "./radio-stations";
import { parseRadioStations } from "./radio-station-validation";
import { protectRecordChanges } from "./record-store";

export const RADIO_VAULT_APP = "tc-jukebox-radio-v1";
export const RADIO_VAULT_SCHEMA = "tc-jukebox-radio/v1";
export function parseRadioVault(value: unknown): RadioStationStore {
  const encoded = JSON.stringify(value);
  if (!encoded || new TextEncoder().encode(encoded).byteLength > 2 * 1024 * 1024) throw localizedError("vaultErrorRadioSize");
  return parseRadioStations(value);
}
/** Preserve stations edited locally after the controller captured its snapshot. */
export function protectRadioChanges(base: RadioStationStore, current: RadioStationStore, merged: RadioStationStore): RadioStationStore {
  return protectRecordChanges(base, current, merged);
}
export { emptyRadioStations, mergeRadioStations };
