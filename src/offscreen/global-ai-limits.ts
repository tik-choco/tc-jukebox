import { MAX_GLOBAL_AI_SONG_BYTES } from "./global-ai-wire";

const HOUR = 3_600_000;
export class GlobalAiLimits {
  private buckets = new Map<number, { total: number; peers: Map<string, number> }>();
  private active = new Map<string, { gid: string; until: number }>();
  constructor(private readonly now = Date.now) {}
  allow(peer: string, gid: string, bytes: number): boolean {
    const now = this.now();
    for (const at of this.buckets.keys()) if (now - at >= HOUR) this.buckets.delete(at);
    for (const [id, state] of this.active) if (state.until <= now) this.active.delete(id);
    if (!this.active.has(peer) && this.active.size >= 2) return false;
    if (this.active.has(peer) && this.active.get(peer)!.gid !== gid) return false;
    let total = 0;
    let personal = 0;
    for (const bucket of this.buckets.values()) {
      personal += bucket.peers.get(peer) ?? 0;
      total += bucket.total;
    }
    if (total + bytes > 96 * 1024 * 1024 || personal + bytes > 3 * MAX_GLOBAL_AI_SONG_BYTES) return false;
    // Round expiry upwards so a bucket can never release an hourly budget early.
    const at = Math.ceil(now / 60_000) * 60_000;
    const bucket = this.buckets.get(at) ?? { total: 0, peers: new Map<string, number>() };
    bucket.total += bytes;
    bucket.peers.set(peer, (bucket.peers.get(peer) ?? 0) + bytes);
    this.buckets.set(at, bucket);
    this.active.set(peer, { gid, until: now + 60_000 });
    return true;
  }
  finish(peer: string): void { this.active.delete(peer); }
  clearActive(): void { this.active.clear(); }
}
