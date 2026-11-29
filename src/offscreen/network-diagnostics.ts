import { networkDiagnostics, sanitizeDiagnosticMessageType } from "../shared/network-diagnostics";
import { PROTOCOL_VERSION } from "../core/constants";
import {
  EVENT_OVERLAY, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_NEIGHBORS,
  EVENT_AOI_ENTERED, EVENT_AOI_LEFT, EVENT_NODE_POSITION_UPDATED, EVENT_AOI_NODES,
  EVENT_ALL_CONNECTIONS_LOST, EVENT_ROOM_JOINED, EVENT_ROOM_JOIN_FAILED, EVENT_ROOM_LEFT,
} from "@tik-choco/mistlib-web";

let encoder: TextEncoder | undefined;
const events: Record<number, string> = {
  [EVENT_OVERLAY]: "topology", [EVENT_PEER_CONNECTED]: "peer-connected",
  [EVENT_PEER_DISCONNECTED]: "peer-disconnected", [EVENT_NEIGHBORS]: "topology",
  [EVENT_AOI_ENTERED]: "aoi-entered", [EVENT_AOI_LEFT]: "aoi-left",
  [EVENT_NODE_POSITION_UPDATED]: "topology", [EVENT_AOI_NODES]: "topology",
  [EVENT_ALL_CONNECTIONS_LOST]: "all-connections-lost", [EVENT_ROOM_JOINED]: "joined",
  [EVENT_ROOM_JOIN_FAILED]: "room-join-failed", [EVENT_ROOM_LEFT]: "leave",
};

/** Only envelope metadata reaches the shared sanitizer. Bodies never enter a log entry. */
export function recordWire(room: string, peerId: string, direction: "send" | "receive", payload: unknown, reason?: string, decodedType?: string,
  metadata?: { ignored?: boolean; code?: unknown }): void {
  networkDiagnostics.record("wire", reason && !metadata?.ignored ? "warn" : "info", () => {
    let bytes = 0;
    let envelope: unknown = payload;
    if (typeof payload === "string") bytes = (encoder ??= new TextEncoder()).encode(payload).byteLength;
    else if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) bytes = payload.byteLength;
    let rejection = reason;
    if (bytes > 65_536 && rejection) rejection = "length";
    if ((decodedType === undefined || reason === "format") && bytes <= 65_536) {
      try {
        if (typeof payload === "string") envelope = JSON.parse(payload);
        else if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) envelope = JSON.parse(new TextDecoder().decode(payload));
      } catch { rejection ??= "format"; envelope = undefined; }
    }
    const value = envelope && typeof envelope === "object" ? envelope as Record<string, unknown> : undefined;
    const type = decodedType ?? value?.t ?? value?.type;
    const messageType = sanitizeDiagnosticMessageType(type, room === "AI");
    const expectedVersion = ["hello", "list-req", "list"].includes(messageType) ? PROTOCOL_VERSION : 1;
    if (rejection === "format" && value && "v" in value && value.v !== expectedVersion) rejection = "version";
    return { event: metadata?.ignored ? "ignored" : rejection ? "rejected" : direction, room, peerId, direction, bytes, messageType,
      ...(rejection && !metadata?.ignored ? { reason: rejection } : {}), ...(metadata?.code !== undefined ? { code: metadata.code } : {}) };
  });
}

export function recordRoomEvent(room: string, type: number, peerId: string): void {
  networkDiagnostics.record("p2p", type === EVENT_ALL_CONNECTIONS_LOST || type === EVENT_ROOM_JOIN_FAILED ? "warn" : "info", () => ({
    event: events[type] ?? "event", room, peerId,
  }));
}
