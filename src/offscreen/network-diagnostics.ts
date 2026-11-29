import { networkDiagnostics, sanitizeDiagnosticMessageType } from "../shared/network-diagnostics";
import { PROTOCOL_VERSION } from "../core/constants";

let encoder: TextEncoder | undefined;
const events: Record<number, string> = {
  1: "topology", 2: "peer-connected", 3: "peer-disconnected", 4: "topology",
  5: "aoi-entered", 6: "aoi-left", 7: "topology", 8: "topology",
  9: "all-connections-lost", 10: "joined", 11: "room-join-failed", 12: "leave",
};

/** Only envelope metadata reaches the shared sanitizer. Bodies never enter a log entry. */
export function recordWire(room: string, peerId: string, direction: "send" | "receive", payload: unknown, reason?: string, decodedType?: string): void {
  networkDiagnostics.record("wire", reason ? "warn" : "info", () => {
    let bytes = 0;
    let envelope: unknown = payload;
    if (typeof payload === "string") bytes = (encoder ??= new TextEncoder()).encode(payload).byteLength;
    else if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) bytes = payload.byteLength;
    let rejection = reason;
    if (bytes > 65_536 && rejection) rejection = "length";
    if (bytes <= 65_536) {
      try {
        if (typeof payload === "string") envelope = JSON.parse(payload);
        else if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) envelope = JSON.parse(new TextDecoder().decode(payload));
      } catch { rejection ??= "format"; envelope = undefined; }
    }
    const value = envelope && typeof envelope === "object" ? envelope as Record<string, unknown> : undefined;
    const type = decodedType ?? value?.t ?? value?.type;
    const messageType = sanitizeDiagnosticMessageType(type);
    const expectedVersion = ["hello", "list-req", "list"].includes(messageType) ? PROTOCOL_VERSION : 1;
    if (rejection === "format" && value && "v" in value && value.v !== expectedVersion) rejection = "version";
    return { event: rejection ? "rejected" : direction, room, peerId, direction, bytes, messageType, ...(rejection ? { reason: rejection } : {}) };
  });
}

export function recordRoomEvent(room: string, type: number, peerId: string): void {
  networkDiagnostics.record("p2p", type === 9 || type === 11 ? "warn" : "info", () => ({
    event: events[type] ?? "event", room, peerId,
  }));
}
