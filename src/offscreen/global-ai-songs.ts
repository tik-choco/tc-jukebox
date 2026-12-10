import type { GlobalAiSong, GlobalAiOffer } from "../shared/global-ai";
import { cleanGlobalTitle, MAX_GLOBAL_AI_SONG_BYTES, parseGlobalAiMessage, type GlobalAiMessage, type GlobalAiWireSong } from "./global-ai-wire";
import { encodeSongBytes, SONG_FRAGMENT_BYTES } from "./ai-song-wire";
import { GlobalAiLimits } from "./global-ai-limits";
import { GlobalAiPreviews } from "./global-ai-preview";
import { detectAudioMime } from "../shared/ai-song-response";
import { AppError } from "../shared/app-error";
import { recordWire } from "./network-diagnostics";

export interface GlobalAiOptions {
  read(song: GlobalAiSong): Promise<Uint8Array | null | undefined>;
  onCatalog(offers: GlobalAiOffer[]): void;
  onReset?(): void;
}
const randomId = () => `g:${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
export class GlobalAiSongs {
  private consent: "off" | "receive" | "share" = "off";
  private joined = false;
  private revision = 0;
  private generation = 0;
  private songs: GlobalAiSong[] = [];
  private ids = new Map<string, string>();
  private published = new Map<string, { song: GlobalAiSong; offer: GlobalAiWireSong }>();
  private readonly peers = new Set<string>();
  private readonly requested = new Map<string, number>();
  private readonly replies = new Map<string, { at: number; rev: number }>();
  private readonly remote = new Map<string, GlobalAiOffer[]>();
  private readonly remoteRevisions = new Map<string, number>();
  private readonly transfers = new Map<string, { gid: string; next: number; last: number; until: number; completed: boolean }>();
  private readonly outgoing = new Map<string, { bytes: Uint8Array; until: number; timer: ReturnType<typeof setTimeout> }>();
  private readonly preparing = new Map<string, Promise<Uint8Array | undefined>>();
  private readonly limits: GlobalAiLimits;
  private readonly previews: GlobalAiPreviews;
  constructor(private readonly send: (peer: string, message: GlobalAiMessage) => void,
    private readonly options: GlobalAiOptions, private readonly now = Date.now) {
    this.limits = new GlobalAiLimits(now);
    this.previews = new GlobalAiPreviews(send);
  }
  get catalog(): GlobalAiOffer[] { return [...this.remote.values()].flat().map(offer => ({ ...offer })); }
  publish(consent: "off" | "receive" | "share", songs: GlobalAiSong[]): void {
    if (consent !== this.consent) this.reset(false);
    this.consent = consent;
    this.songs = songs;
    this.rebuild();
  }
  startSession(): void { this.reset(true); this.joined = true; this.rebuild(); }
  stopSession(): void { this.joined = false; this.reset(true); }
  clear(): void { this.songs = []; this.rebuild(); this.reset(true); }
  cancelPreview(): void { this.previews.cancel(); }
  preview(peer: string, gid: string) {
    const offer = this.catalog.find(item => item.peer === peer && item.gid === gid);
    if (!this.joined || this.consent === "off" || !offer) return Promise.reject(new AppError("errPreviewTrackNotFound"));
    return this.previews.fetch(offer);
  }
  peerConnected(peer: string): void { if (peer) this.peers.add(peer); }
  hello(peer: string): void {
    if (!this.joined || this.consent === "off" || !peer) return;
    this.peers.add(peer);
    const previous = this.requested.get(peer);
    if (previous !== undefined && this.now() - previous <= 30_000) return;
    this.requested.set(peer, this.now());
    this.send(peer, { t: "gai-list-req" });
  }
  peerLeft(peer: string): void {
    this.peers.delete(peer); this.requested.delete(peer); this.replies.delete(peer);
    this.remote.delete(peer); this.remoteRevisions.delete(peer); this.transfers.delete(peer); this.previews.peerLeft(peer); this.limits.finish(peer);
    this.options.onCatalog(this.catalog);
  }
  receive(peer: string, payload: unknown): void {
    if (!this.joined || this.consent === "off" || !peer || !this.peers.has(peer)) return;
    const message = parseGlobalAiMessage(payload);
    recordWire("GLOBAL", peer, "receive", payload, message ? undefined : "format");
    if (!message) return;
    if (message.t === "gai-list-req") { if (this.consent === "share") this.list(peer); }
    else if (message.t === "gai-list") {
      if (!this.requested.has(peer)) return;
      if (message.rev <= (this.remoteRevisions.get(peer) ?? -1)) return;
      this.remoteRevisions.set(peer, message.rev);
      this.remote.set(peer, message.songs.map(song => ({ ...song, peer })));
      this.previews.retain(this.catalog);
      this.options.onCatalog(this.catalog);
    } else if (message.t === "gai-chunk") this.previews.chunk(peer, message);
    else if (this.consent === "share") void this.chunk(peer, message.gid, message.offset).catch(() => {});
  }
  private reset(rotate: boolean): void {
    this.generation++; this.previews.clear(); this.clearOutgoing(); this.transfers.clear(); this.remoteRevisions.clear();
    this.remote.clear(); this.requested.clear(); this.limits.clearActive();
    if (rotate) { this.ids.clear(); this.peers.clear(); this.replies.clear(); }
    this.options.onCatalog([]); this.options.onReset?.();
  }
  private rebuild(): void {
    const next = new Map<string, { song: GlobalAiSong; offer: GlobalAiWireSong }>();
    const present = new Set(this.songs.map(song => song.id));
    for (const id of this.ids.keys()) if (!present.has(id)) this.ids.delete(id);
    if (this.consent === "share") for (const song of this.songs) {
      if (next.size >= 8) break;
      if (song.globalShare !== true || song.source || song.bytes < 1 || song.bytes > MAX_GLOBAL_AI_SONG_BYTES) continue;
      const title = cleanGlobalTitle(song.title);
      if (!title) continue;
      const gid = this.ids.get(song.id) ?? randomId(); this.ids.set(song.id, gid);
      const offer: GlobalAiWireSong = { gid, title, mime: song.mime, bytes: song.bytes,
        ...(song.durationSec === undefined ? {} : { durationSec: song.durationSec }) };
      next.set(gid, { song, offer });
    }
    const changed = JSON.stringify([...this.published.values()].map(value => value.offer)) !== JSON.stringify([...next.values()].map(value => value.offer))
      || [...next].some(([gid, value]) => this.published.get(gid)?.song.partId !== value.song.partId);
    if (!changed) return;
    this.published = next;
    this.generation++; this.clearOutgoing(); this.transfers.clear(); this.limits.clearActive(); this.revision++;
    if (this.joined) for (const peer of this.replies.keys()) this.list(peer, true);
  }
  private list(peer: string, force = false): void {
    const previous = this.replies.get(peer);
    if (!force && previous?.rev === this.revision && this.now() - previous.at <= 30_000) return;
    this.send(peer, { t: "gai-list", rev: this.revision, songs: [...this.published.values()].map(value => value.offer) });
    this.replies.set(peer, { at: this.now(), rev: this.revision });
  }
  private async audio(gid: string, song: GlobalAiSong): Promise<Uint8Array | undefined> {
    for (const [id, cache] of this.outgoing) if (cache.until <= this.now()) this.dropOutgoing(id);
    const cached = this.outgoing.get(gid);
    if (cached) return cached.bytes;
    const pending = this.preparing.get(gid);
    if (pending) return pending;
    if (this.outgoing.size + this.preparing.size >= 2) {
      const inUse = new Set([...this.transfers.values()].filter(transfer => !transfer.completed).map(transfer => transfer.gid));
      const idle = [...this.outgoing.keys()].find(id => !inUse.has(id));
      if (!idle) return;
      this.dropOutgoing(idle);
    }
    const generation = this.generation;
    const promise = this.options.read(song).then(bytes => {
      if (generation !== this.generation || !bytes || bytes.length !== song.bytes || detectAudioMime(bytes) !== song.mime) return;
      const timer = setTimeout(() => this.dropOutgoing(gid), 60_000);
      this.outgoing.set(gid, { bytes, until: this.now() + 60_000, timer });
      return bytes;
    }).catch(() => undefined).finally(() => { if (this.preparing.get(gid) === promise) this.preparing.delete(gid); });
    this.preparing.set(gid, promise);
    return promise;
  }
  private async chunk(peer: string, gid: string, offset: number): Promise<void> {
    const value = this.published.get(gid);
    if (!value || !this.replies.has(peer) || offset >= value.offer.bytes) return;
    for (const [id, transfer] of this.transfers) if (transfer.until <= this.now()) this.transfers.delete(id);
    let transfer = this.transfers.get(peer);
    if (transfer && offset === 0 && (transfer.completed || transfer.gid !== gid)) {
      this.limits.finish(peer);
      this.transfers.delete(peer);
      transfer = undefined;
    }
    if (transfer ? transfer.gid !== gid || (offset !== transfer.next && offset !== transfer.last) : offset !== 0) return;
    const generation = this.generation;
    const length = Math.min(SONG_FRAGMENT_BYTES, value.offer.bytes - offset);
    if (!this.limits.allow(peer, gid, length)) return;
    const active = transfer ?? { gid, next: 0, last: 0, until: this.now() + 60_000, completed: false };
    this.transfers.set(peer, active);
    const bytes = await this.audio(gid, value.song);
    if (!bytes || generation !== this.generation || !this.joined || this.consent !== "share" || !this.peers.has(peer)
      || this.published.get(gid) !== value || this.transfers.get(peer) !== active
      || (offset !== active.next && offset !== active.last)) return;
    active.last = offset; active.next = offset + length; active.until = this.now() + 60_000;
    if (offset + length === bytes.length) { active.completed = true; this.limits.finish(peer); }
    this.send(peer, { t: "gai-chunk", gid, offset, data: encodeSongBytes(bytes.subarray(offset, offset + length)) });
  }
  private dropOutgoing(gid: string): void {
    clearTimeout(this.outgoing.get(gid)?.timer);
    this.outgoing.delete(gid);
  }
  private clearOutgoing(): void {
    for (const gid of this.outgoing.keys()) this.dropOutgoing(gid);
  }
}
