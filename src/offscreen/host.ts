import {
  DELIVERY_RELIABLE, EVENT_ALL_CONNECTIONS_LOST, EVENT_AOI_ENTERED, EVENT_AOI_LEFT,
  EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW, EVENT_ROOM_JOIN_FAILED,
  EVENT_ROOM_JOINED,
} from "@tik-choco/mistlib-web";
import { JUKEBOX_ROOM_ID } from "../core/constants";
import type { OffscreenEvent, PublishMessage } from "../shared/messages";
import { ProtocolHost } from "./protocol";
import { AiNetwork } from "./ai-network";
import type { AiMessage } from "../shared/ai-config";

export interface NodeTransport {
  init(): Promise<void>;
  joinRoomAsync(room: string): Promise<void>;
  leaveRoom(room: string): void;
  onEvent(handler: (type: number, from: string, payload: unknown, room: string) => void): void;
  sendMessage(to: string, payload: string, delivery: typeof DELIVERY_RELIABLE, room: string): void;
  updatePosition(x: number, y: number, z: number, room: string): void;
}

export async function deadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("ルーム参加がタイムアウトしました")), ms);
    })]);
  } finally { clearTimeout(timer); }
}

export const retryDelay = (attempt: number): number => Math.min(300_000, 1000 * 2 ** Math.min(attempt, 9));

export class OffscreenHost {
  private readonly protocol: ProtocolHost;
  private readonly ai: AiNetwork;
  private aiRoomId = "";
  private joined = false;
  private stopped = false;
  private joining = false;
  private initialized = false;
  private attempt = 0;
  private retry?: ReturnType<typeof setTimeout>;
  private announce?: ReturnType<typeof setInterval>;

  constructor(private readonly node: NodeTransport, private readonly notify: (event: OffscreenEvent) => void) {
    this.ai = new AiNetwork(node, (roomId, providers, roomStatus) => {
      notify({ target: "background", type: "ai-providers", roomId, providers, roomStatus });
    });
    this.protocol = new ProtocolHost({
      sendMessage: (to, payload) => {
        if (this.joined) node.sendMessage(to, payload, DELIVERY_RELIABLE, JUKEBOX_ROOM_ID);
      },
      updatePosition: (x, y, z) => {
        if (this.joined) node.updatePosition(x, y, z, JUKEBOX_ROOM_ID);
      },
    }, notify);
    node.onEvent((type, from, payload, room) => this.event(type, from, payload, room));
  }

  async start(): Promise<void> {
    this.announce = setInterval(() => {
      if (this.joined) {
        this.protocol.hello();
        this.status("online");
      }
    }, 60_000);
    await this.join();
  }

  publish(message: PublishMessage): void {
    this.protocol.publish(message);
    this.aiRoomId = message.aiRoomId ?? "";
    if (this.initialized) this.ai.setRoom(this.aiRoomId);
  }

  requestAi(roomId: string, messages: AiMessage[], model?: string): Promise<string> {
    if (roomId !== this.ai.roomId) return Promise.reject(new Error("AI ルームに接続されていません"));
    return this.ai.request(messages, model);
  }

  stop(): void {
    this.stopped = true;
    this.joined = false;
    this.protocol.disconnect();
    this.ai.disconnect();
    clearTimeout(this.retry);
    clearInterval(this.announce);
    if (this.initialized) this.node.leaveRoom(JUKEBOX_ROOM_ID);
  }

  private status(status: "offline" | "connecting" | "online" | "error"): void {
    this.notify({ target: "background", type: "net-status", status });
  }

  private async join(): Promise<void> {
    if (this.stopped || this.joining) return;
    this.joining = true;
    this.status("connecting");
    try {
      if (!this.initialized) {
        await this.node.init();
        this.initialized = true;
        if (!this.stopped) this.ai.setRoom(this.aiRoomId);
      }
      if (this.stopped) return;
      await deadline(this.node.joinRoomAsync(JUKEBOX_ROOM_ID), 30_000);
      if (this.stopped) return;
      this.onJoined();
    } catch {
      this.joined = false;
      this.protocol.disconnect();
      this.status("error");
      if (this.initialized) this.node.leaveRoom(JUKEBOX_ROOM_ID);
      this.scheduleRetry();
    } finally { this.joining = false; }
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.join();
    }, retryDelay(this.attempt++));
  }

  private onJoined(): void {
    if (this.joined || this.stopped) return;
    this.joined = true;
    this.attempt = 0;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.status("online");
    this.protocol.position();
    this.protocol.hello();
  }

  private event(type: number, from: string, payload: unknown, room: string): void {
    if (this.stopped) return;
    this.ai.event(type, from, payload, room);
    if (room !== JUKEBOX_ROOM_ID && !(room === "" && type === EVENT_ALL_CONNECTIONS_LOST)) return;
    switch (type) {
      case EVENT_RAW:
        if (this.joined) this.protocol.receive(from, payload);
        break;
      case EVENT_PEER_CONNECTED: this.protocol.hello(from); break;
      case EVENT_PEER_DISCONNECTED:
        this.protocol.peerLeft(from);
        this.notify({ target: "background", type: "peer-left", id: from }); break;
      case EVENT_AOI_ENTERED:
      case EVENT_AOI_LEFT:
        this.notify({ target: "background", type: "peer-aoi", id: from, nearby: type === EVENT_AOI_ENTERED }); break;
      case EVENT_ROOM_JOINED:
        if (this.joining) this.onJoined();
        break;
      case EVENT_ROOM_JOIN_FAILED:
      case EVENT_ALL_CONNECTIONS_LOST:
        this.joined = false;
        this.protocol.disconnect();
        this.status(type === EVENT_ROOM_JOIN_FAILED ? "error" : "offline");
        this.scheduleRetry(); break;
    }
  }
}
