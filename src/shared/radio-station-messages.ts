import type { RadioSeed } from "../core/radio";
import type { PlaybackRequestContext } from "./messages";

export type RadioStationRequest =
  | { type: "radio-station-save"; name: string; seed: RadioSeed }
  | { type: "radio-station-rename"; id: string; name: string }
  | { type: "radio-station-delete"; id: string }
  | ({ type: "radio-station-start"; id: string } & PlaybackRequestContext);
/** `existing` is set when a station with the same starting point was already saved; nothing new is created then. */
export type RadioStationResult = { ok: true; id: string; existing?: true; stationName?: string };
export function isRadioStationRequest(value: { type?: unknown }): value is RadioStationRequest {
  return ["radio-station-save", "radio-station-rename", "radio-station-delete", "radio-station-start"].includes(String(value.type));
}
