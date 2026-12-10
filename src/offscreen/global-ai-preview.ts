import { detectAudioMime } from "../shared/ai-song-response";
import { AppError } from "../shared/app-error";
import type { GlobalAiOffer, GlobalAiMessage } from "./global-ai-wire";
import { decodeSongBytes, SONG_FRAGMENT_BYTES } from "./ai-song-wire";

export interface GlobalAiPreview { offer: GlobalAiOffer; audio: Blob }
type Pending = { offer: GlobalAiOffer; bytes: Uint8Array<ArrayBuffer>; offset: number; retries: number;
  resolve(value: GlobalAiPreview): void; reject(error: Error): void; retry?: ReturnType<typeof setTimeout>; deadline?: ReturnType<typeof setTimeout> };

export class GlobalAiPreviews {
  private pending?: Pending;
  private readonly cache = new Map<string, GlobalAiPreview>();
  constructor(private readonly send: (peer: string, message: GlobalAiMessage) => void) {}
  fetch(offer: GlobalAiOffer): Promise<GlobalAiPreview> {
    if (this.pending) return Promise.reject(new AppError("errGlobalPreviewPending"));
    const cached = this.cache.get(`${offer.peer}/${offer.gid}`);
    if (cached && JSON.stringify(cached.offer) === JSON.stringify(offer)) return Promise.resolve(cached);
    this.cache.delete(`${offer.peer}/${offer.gid}`);
    while (this.cache.size >= 2 || [...this.cache.values()].reduce((sum, value) => sum + value.audio.size, 0) + offer.bytes > 24 * 1024 * 1024) {
      this.cache.delete(this.cache.keys().next().value!);
    }
    return new Promise((resolve, reject) => {
      const pending: Pending = { offer, bytes: new Uint8Array(offer.bytes), offset: 0, retries: 0, resolve, reject };
      this.pending = pending;
      pending.deadline = setTimeout(() => this.cancel(), 60_000);
      this.request(pending);
    });
  }
  chunk(peer: string, message: Extract<GlobalAiMessage, { t: "gai-chunk" }>): void {
    const p = this.pending;
    if (!p || p.offer.peer !== peer || p.offer.gid !== message.gid || message.offset !== p.offset) return;
    const bytes = decodeSongBytes(message.data);
    if (bytes.length !== Math.min(SONG_FRAGMENT_BYTES, p.offer.bytes - p.offset)) { this.cancel(); return; }
    clearTimeout(p.retry);
    p.bytes.set(bytes, p.offset);
    p.offset += bytes.length;
    p.retries = 0;
    if (p.offset < p.offer.bytes) { this.request(p); return; }
    if (detectAudioMime(p.bytes) !== p.offer.mime) { this.cancel(); return; }
    clearTimeout(p.deadline);
    this.pending = undefined;
    const result = { offer: p.offer, audio: new Blob([p.bytes], { type: p.offer.mime }) };
    this.cache.set(`${peer}/${message.gid}`, result);
    p.resolve(result);
  }
  cancel(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = undefined;
    clearTimeout(p.retry); clearTimeout(p.deadline);
    p.reject(new AppError("errGlobalPreviewEnded"));
  }
  peerLeft(peer: string): void {
    if (this.pending?.offer.peer === peer) this.cancel();
    for (const [key, value] of this.cache) if (value.offer.peer === peer) this.cache.delete(key);
  }
  retain(offers: GlobalAiOffer[]): void {
    const valid = (offer: GlobalAiOffer) => offers.some(value => JSON.stringify(value) === JSON.stringify(offer));
    if (this.pending && !valid(this.pending.offer)) this.cancel();
    for (const [key, value] of this.cache) if (!valid(value.offer)) this.cache.delete(key);
  }
  clear(): void { this.cancel(); this.cache.clear(); }
  private request(p: Pending): void {
    p.retry = setTimeout(() => {
      if (this.pending !== p) return;
      if (p.retries++ >= 3) this.cancel();
      else this.request(p);
    }, 1000);
    this.send(p.offer.peer, { t: "gai-fetch", gid: p.offer.gid, offset: p.offset });
  }
}
