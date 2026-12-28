import { expect, vi } from "vitest";
import type { RoomEventHandler } from "@tik-choco/mistseed";
import type { DidSigner } from "@tik-choco/mistseed/identity";
import { EVENT_RAW, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, DELIVERY_RELIABLE } from "@tik-choco/mistlib-web";
import { createDidSigner } from "./did-signer";
import { waitFor } from "./friend-test-clock";
import { FriendNetwork } from "../src/offscreen/friend-network";
import { parseInvite } from "../src/offscreen/friend-protocol";
import { friendInviteDisplayKey } from "../src/shared/friends";
import type { FriendState } from "../src/shared/friends";

/** The members that the tests use. Older versions of the network share them. */
export type TestNetwork = Pick<FriendNetwork, "start" | "stop" | "command" | "publish">;
export type NetworkClass<T extends TestNetwork> = new (...args: ConstructorParameters<typeof FriendNetwork>) => T;

const running: TestNetwork[] = [];
export function stopNetworks(): void { running.splice(0).forEach(network => network.stop()); }

export class FakeRooms {
  readonly members = new Map<string, Set<Endpoint>>();
  readonly sent: { from: string; to: string; room: string; message: Record<string, unknown>; payload: string }[] = [];
  holdApprovals = false;
  /** Rewrites a payload on its way, as a relay could. Undefined drops it. */
  relay?: (payload: string, message: Record<string, unknown>) => string | undefined;
  readonly held: (() => void)[] = [];
  send(sender: Endpoint, to: string, payload: string, room: string): void {
    const message = JSON.parse(payload.slice(payload.indexOf("\n") + 1));
    this.sent.push({ from: sender.id, to, room, message, payload });
    const relayed = this.relay ? this.relay(payload, message) : payload;
    if (relayed === undefined) return;
    const deliver = () => {
      for (const endpoint of this.members.get(room) ?? []) if (endpoint !== sender && (!to || endpoint.id === to)) {
        queueMicrotask(() => endpoint.handlers.get(room)?.(EVENT_RAW, sender.id, relayed));
      }
    };
    if (this.holdApprovals && message.t === "friend-approved") this.held.push(deliver);
    else deliver();
  }
}

export class Endpoint {
  readonly handlers = new Map<string, RoomEventHandler>();
  readonly values = new Map<string, string>();
  readonly storage = {
    getItem: (key: string) => this.values.get(key) ?? null,
    setItem: (key: string, value: string) => { this.values.set(key, value); },
    removeItem: (key: string) => { this.values.delete(key); },
  };
  readonly node = {
    sendMessage: (to: string, payload: string, _delivery: typeof DELIVERY_RELIABLE, room: string) => this.bus.send(this, to, payload, room),
    updatePosition: () => {},
    isRoomJoined: (room: string) => this.bus.members.get(room)?.has(this) ?? false,
  };
  readonly manager = {
    ensureReady: async () => {},
    subscribe: (room: string, handler: RoomEventHandler) => { this.handlers.set(room, handler); return () => { this.handlers.delete(room); }; },
    acquire: (room: string) => {
      const peers = this.bus.members.get(room) ?? new Set<Endpoint>();
      this.bus.members.set(room, peers);
      for (const peer of peers) queueMicrotask(() => {
        peer.handlers.get(room)?.(EVENT_PEER_CONNECTED, this.id, null);
        this.handlers.get(room)?.(EVENT_PEER_CONNECTED, peer.id, null);
      });
      peers.add(this);
      return { ready: Promise.resolve(), release: () => {
        if (!peers.delete(this)) return;
        for (const peer of peers) queueMicrotask(() => peer.handlers.get(room)?.(EVENT_PEER_DISCONNECTED, this.id, null));
      } };
    },
  };
  state!: FriendState;
  network!: FriendNetwork;
  /** The running version. Same as `network` unless a test replaced it. */
  active!: TestNetwork;
  constructor(readonly bus: FakeRooms, readonly id: string, readonly identity: DidSigner, readonly clock: () => number) {}
  async start(): Promise<void> { this.network = await this.run(FriendNetwork); }
  /** Runs any version of the network on this endpoint's DID and storage. */
  async run<T extends TestNetwork>(Network: NetworkClass<T>): Promise<T> {
    const network = new Network(this.node, this.manager, this.identity, this.id, this.storage, state => { this.state = state; }, this.clock);
    this.active = network;
    running.push(network);
    await network.start();
    return network;
  }
  async replace(Network: NetworkClass<TestNetwork>): Promise<void> {
    this.active.stop();
    await this.run(Network);
  }
}

export async function setup(count = 2) {
  const bus = new FakeRooms();
  const endpoints: Endpoint[] = [];
  for (let i = 0; i < count; i++) {
    const endpoint = new Endpoint(bus, `dummy-node-${i}`, await createDidSigner(), Date.now);
    await endpoint.start();
    endpoints.push(endpoint);
  }
  return { bus, endpoints, advance: (ms: number) => { vi.setSystemTime(Date.now() + ms); } };
}

export async function invite(endpoint: Endpoint) {
  const reply = await endpoint.active.command({ type: "create", name: "招待者" });
  expect(reply.ok).toBe(true);
  if (!reply.ok || !reply.inviteId) throw new Error("Invite creation failed");
  const link = endpoint.values.get(friendInviteDisplayKey(reply.inviteId))!;
  const parsed = await parseInvite(link);
  if (!parsed) throw new Error("Invite parsing failed");
  return { id: reply.inviteId, link, parsed };
}

export async function connect(a: Endpoint, b: Endpoint, link: string) {
  expect(await b.active.command({ type: "request", link, name: "申請者" })).toEqual({ ok: true });
  await waitFor(() => expect(a.state.pending.some(item => item.did === b.identity.did)).toBe(true));
  const pending = a.state.pending.find(item => item.did === b.identity.did)!;
  expect(await a.active.command({ type: "approve", id: pending.id })).toEqual({ ok: true });
  await waitFor(() => {
    expect(a.state.friends.find(item => item.did === b.identity.did)?.online).toBe(true);
    expect(b.state.friends.find(item => item.did === a.identity.did)?.online).toBe(true);
  });
}

/** Waits until no endpoint has work left, following replies between them. Unlike a fixed wait, this holds under load. */
export async function idle(...endpoints: Endpoint[]): Promise<void> {
  // One round per hop. A request, its reply and the first pair room messages take fewer than eight.
  for (let round = 0; round < 8; round++) for (const endpoint of endpoints) {
    const network = endpoint.active as unknown as {
      receiving: boolean; received: unknown[]; controls: Map<string, unknown>;
      enqueue(operation: () => Promise<void>): Promise<void>;
    };
    await network.enqueue(async () => {});
    await waitFor(() => {
      expect(network.receiving).toBe(false);
      expect(network.received).toHaveLength(0);
      expect(network.controls.size).toBe(0);
    });
  }
}
