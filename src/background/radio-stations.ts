import type { RadioSeed } from "../core/radio";
import { localizedError } from "../shared/localized-message";
import { assertPlaylistStoreReadable } from "../shared/storage";
import type { LocalData } from "../shared/storage";
import { emptyRadioStations, pruneRadioStations, RADIO_STATION_LIMIT, radioSeedKey, radioStationName, startableRadioSeed,
  truncatedRadioStationName } from "../shared/radio-stations";
import type { RadioStation } from "../shared/radio-stations";
import type { RadioStationRequest, RadioStationResult } from "../shared/radio-station-messages";
import { parseRadioStations } from "../shared/radio-station-validation";
import { parseRadioVault } from "../shared/radio-vault";
import { parseRadioSeed } from "./radio";

interface Deps {
  run<T>(task: () => Promise<T>): Promise<T>;
  getData(): LocalData;
  save(patch: Partial<LocalData>): Promise<void>;
}
function stationId(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 200) throw localizedError("radioStationNotFound");
  return value;
}
/** Saves, renames and deletes radio stations. Starting one goes through the ordinary radio start (see `seed`). */
export function createRadioStationManager({ run, getData, save }: Deps) {
  const current = () => {
    const data = getData();
    assertPlaylistStoreReadable(data, "radioStationsV1");
    return pruneRadioStations(data.radioStationsV1 ?? emptyRadioStations());
  };
  return {
    handle(request: Exclude<RadioStationRequest, { type: "radio-station-start" }>): Promise<RadioStationResult> {
      return run(async () => {
        const store = current();
        const items = { ...store.items };
        const deleted = { ...store.deleted };
        let station: RadioStation;
        switch (request.type) {
          case "radio-station-save": {
            const seed = parseRadioSeed(request.seed);
            // The dashboard sends the radio display name, which a long title or artist can make longer than 80 characters.
            const name = truncatedRadioStationName(request.name);
            const key = radioSeedKey(seed);
            const existing = Object.values(items).find(item => radioSeedKey(item.seed) === key);
            if (existing) return { ok: true, id: existing.id, existing: true, stationName: existing.name };
            if (Object.keys(items).length >= RADIO_STATION_LIMIT) throw localizedError("radioStationLimit", RADIO_STATION_LIMIT);
            const now = Math.max(Date.now(), store.prunedBefore);
            station = { id: crypto.randomUUID(), name, seed, createdAt: now, updatedAt: now };
            items[station.id] = station;
            break;
          }
          case "radio-station-rename":
          case "radio-station-delete": {
            const id = stationId(request.id);
            if (!Object.hasOwn(items, id)) throw localizedError("radioStationNotFound");
            const previous = items[id];
            const updatedAt = Math.max(Date.now(), previous.updatedAt + 1);
            if (request.type === "radio-station-delete") {
              station = previous;
              delete items[id];
              deleted[id] = updatedAt;
            } else {
              station = { ...previous, name: radioStationName(request.name), updatedAt };
              items[id] = station;
            }
            break;
          }
          default: throw localizedError("radioStationNotFound");
        }
        const next = { items, deleted, prunedBefore: store.prunedBefore };
        // Deletion also lets an older local store shrink back under the vault size limit.
        await save({ radioStationsV1: request.type === "radio-station-delete" ? parseRadioStations(next) : parseRadioVault(next) });
        return { ok: true, id: station.id };
      });
    },
    /** The starting point of a saved station; call inside the serialized task that starts the radio. */
    seed(value: unknown): RadioSeed {
      const id = stationId(value);
      const store = current();
      if (!Object.hasOwn(store.items, id)) throw localizedError("radioStationNotFound");
      const seed = startableRadioSeed(store.items[id].seed);
      if (!seed) throw localizedError("radioStationUnsupported");
      return seed;
    },
  };
}
