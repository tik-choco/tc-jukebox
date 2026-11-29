import { PROTOCOL_VERSION } from "../core/constants";

const TTL_MS = 10 * 60_000;
const MAX_PEERS = 1000;

/** Session-only rejected hello senders. Only aggregated counts leave this object. */
export class PeerVersions {
  private readonly peers = new Map<string, { version: number; at: number }>();

  constructor(private readonly now = Date.now) {}

  record(id: string, version: number): void {
    if (!id || !Number.isSafeInteger(version) || version <= 0 || version === PROTOCOL_VERSION) return;
    this.prune();
    this.peers.delete(id);
    this.peers.set(id, { version, at: this.now() });
    if (this.peers.size > MAX_PEERS) this.peers.delete(this.peers.keys().next().value!);
  }

  remove(id: string): void { this.peers.delete(id); }
  clear(): void { this.peers.clear(); }

  prune(): void {
    const cutoff = this.now() - TTL_MS;
    for (const [id, peer] of this.peers) if (peer.at <= cutoff) this.peers.delete(id);
  }

  counts(): { version: number; count: number }[] {
    this.prune();
    const counts = new Map<number, number>();
    for (const { version } of this.peers.values()) counts.set(version, (counts.get(version) ?? 0) + 1);
    return [...counts].sort(([a], [b]) => a - b).map(([version, count]) => ({ version, count }));
  }
}
