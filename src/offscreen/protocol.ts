import { MAX_SHARED_TRACKS, PEER_TTL_MS, PROTOCOL_VERSION, WORLD_SCALE } from "../core/constants";
import { decodeWire, encodeWire, incompatibleHelloVersion, toWireTrack } from "../core/protocol";
import type { WireMessage } from "../core/protocol";
import type { SharedTrack } from "../core/types";
import type { OffscreenEvent, PublishMessage } from "../shared/messages";
import { recordWire } from "./network-diagnostics";

export interface ProtocolTransport {
  sendMessage(to: string, payload: string): void;
  updatePosition(x: number, y: number, z: number): void;
}

const MAX_WIRE_BYTES = 65_536;
const LIST_REPLY_INTERVAL_MS = 30_000;
const encoder = new TextEncoder();

/** JSON overhead and UTF-8 expansion both count toward mistlib's message limit. */
export function fitSharedTracks(rev: number, tracks: SharedTrack[]): SharedTrack[] {
  const result: SharedTrack[] = [];
  let bytes = encoder.encode(encodeWire({ t: "list", v: PROTOCOL_VERSION, rev, tracks: [] })).byteLength;
  for (const item of tracks.slice(0, MAX_SHARED_TRACKS)) {
    const candidate = { track: toWireTrack(item.track), rating: item.rating };
    const extra = encoder.encode(JSON.stringify(candidate)).byteLength + (result.length ? 1 : 0);
    if (bytes + extra > MAX_WIRE_BYTES) continue;
    result.push(candidate);
    bytes += extra;
  }
  return result;
}

/** Owns only validated wire messages. The browser host owns connection lifecycle. */
export class ProtocolHost {
  private published?: PublishMessage;
  private readonly revisions = new Map<string, { rev: number; receivedAt: number }>();
  private readonly announced = new Map<string, Extract<WireMessage, { t: "hello" }>>();
  private readonly listReplies = new Map<string, { at: number; rev: number }>();

  constructor(
    private readonly transport: ProtocolTransport,
    private readonly notify: (event: OffscreenEvent) => unknown,
    private readonly now = Date.now,
    private readonly selfPeerId?: string,
    private readonly onHello?: (peer: string) => void,
  ) {}

  publish(message: PublishMessage): void {
    if (message.global === "off" || message.global === undefined) {
      this.revisions.clear();
      this.announced.clear();
    }
    this.published = { ...message, tracks: fitSharedTracks(message.rev, message.tracks) };
    this.position();
    this.hello();
  }

  position(): void {
    if (this.published?.global !== "share") return;
    const [x, y, z] = this.published.profile.position;
    this.transport.updatePosition(x * WORLD_SCALE, y * WORLD_SCALE, z * WORLD_SCALE);
  }

  hello(to = ""): void {
    const message = this.published;
    if (message?.global !== "share") return;
    const profile = { ...message.profile, vector: message.profile.vector.map(value => Number(value.toFixed(4))) };
    this.send(to, { t: "hello", v: PROTOCOL_VERSION, profile,
      rev: message.rev, count: message.tracks.length });
  }

  peerLeft(peerId: string): void {
    this.listReplies.delete(peerId);
    this.announced.delete(peerId);
  }

  disconnect(): void {
    this.listReplies.clear();
    this.announced.clear();
  }

  receive(from: string, payload: unknown): void {
    if (!this.published || !["receive", "share"].includes(this.published.global ?? "off")) return;
    const message = decodeWire(payload);
    recordWire("GLOBAL", from, "receive", payload, !message ? "format" : !from || from === this.selfPeerId ? "sender" : undefined);
    if (!message && from && from !== this.selfPeerId) {
      const version = incompatibleHelloVersion(payload);
      if (version !== undefined) this.notify({ target: "background", type: "peer-version", id: from, version });
    }
    if (!message || !from || from === this.selfPeerId) return;
    if (message.t === "hello") {
      this.onHello?.(from);
      this.announced.set(from, message);
      const notification = this.notify({ target: "background", type: "peer-hello", id: from,
        profile: message.profile, rev: message.rev, count: message.count });
      const cached = this.revisions.get(from);
      if (!cached || cached.rev !== message.rev || this.now() - cached.receivedAt >= PEER_TTL_MS) {
        void Promise.resolve(notification).catch(() => {});
        this.send(from, { t: "list-req", v: PROTOCOL_VERSION });
      } else {
        // The worker may have evicted its saved list while this revision cache survived.
        void Promise.resolve(notification).then(reply => {
          if (reply && typeof reply === "object" && "needsList" in reply && reply.needsList === true
            && this.announced.get(from) === message && this.revisions.get(from) === cached
            && ["receive", "share"].includes(this.published?.global ?? "off")) {
            this.revisions.delete(from);
            this.send(from, { t: "list-req", v: PROTOCOL_VERSION });
          }
        }).catch(() => {});
      }
    } else if (message.t === "list-req" && this.published.global === "share") {
      const { rev, tracks } = this.published;
      const at = this.now();
      const previous = this.listReplies.get(from);
      if (previous && previous.rev === rev && at - previous.at <= LIST_REPLY_INTERVAL_MS) return;
      this.send(from, { t: "list", v: PROTOCOL_VERSION, rev, tracks });
      this.listReplies.set(from, { at, rev });
    } else if (message.t === "list") {
      // A list can only populate the cache after its corresponding hello.
      const hello = this.announced.get(from);
      if (!hello || hello.rev !== message.rev) {
        recordWire("GLOBAL", from, "receive", payload, "stale-revision");
        return;
      }
      this.revisions.set(from, { rev: message.rev, receivedAt: this.now() });
      this.notify({ target: "background", type: "peer-list", id: from, rev: message.rev, tracks: message.tracks });
    }
  }

  private send(to: string, message: WireMessage): void {
    const payload = encodeWire(message);
    recordWire("GLOBAL", to, "send", payload);
    this.transport.sendMessage(to, payload);
  }
}
