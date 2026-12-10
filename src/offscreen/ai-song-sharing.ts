import { AppError } from "../shared/app-error";
import { decryptSong, encryptSong, songHash } from "./ai-song-cipher";
import { decodeSongBytes, encodeSongBytes, SONG_FRAGMENT_BYTES, SONG_MAX_BYTES, type SongMessage, type SongOffer } from "./ai-song-wire";
import { SongRevisions } from "./ai-song-revisions";
import { SongDelivery } from "./ai-song-delivery";

export interface ShareableSong {
  id: string; title: string; mime: string; bytes: number; partId: string; visibility: string; source?: unknown;
}
export interface SongSharingHooks {
  revisions?: SongRevisions;
  ids(): Promise<string[]>;
  offered?(did: string, id: string): void;
  previous?(did: string): string[];
  enabled(): Promise<boolean>;
  get(id: string): Promise<ShareableSong | undefined>;
  read(partId: string): Promise<Uint8Array | null>;
  receive(did: string, name: string, offer: SongOffer, bytes: Uint8Array, isCurrent: () => boolean, reoffer: boolean): Promise<unknown>;
  revoke(did: string, id: string): Promise<unknown>;
  store(bytes: Uint8Array): Promise<string>;
  retrieve(cid: string, signal?: AbortSignal): Promise<Uint8Array | null>;
}
type Reservation = { did: string; bytes: number };
type Incoming = { offer: SongOffer; reoffer: boolean; bytes?: Uint8Array<ArrayBuffer>; reservation?: Reservation;
  abort: AbortController; retrieving: boolean; processing: boolean; pending?: Promise<unknown>;
  offset: number; retries: number; timer?: ReturnType<typeof setTimeout> };
type Outgoing = { offer: SongOffer; box: Uint8Array; expires: number };

/** Called only after the friend pair room has authenticated the sender's DID. */
export class SongSharing {
  private readonly delivery = new SongDelivery();
  private readonly revisions: SongRevisions;
  private readonly offered = new Map<string, Set<string>>();
  private readonly incoming = new Map<string, Incoming>();
  private readonly reservations = new Set<Reservation>();
  private readonly offerQueues = new Map<string, Promise<unknown>>();
  private readonly outgoing = new Map<string, Outgoing>();
  private readonly preparing = new Map<string, Promise<Outgoing | undefined>>();
  constructor(private readonly hooks: SongSharingHooks,
    private readonly send: (did: string, message: SongMessage) => Promise<void>,
    private readonly authenticated: (did: string) => boolean,
    private readonly name: (did: string) => string) { this.revisions = hooks.revisions ?? new SongRevisions(); }

  async sync(did: string): Promise<void> {
    for (const id of await this.hooks.ids()) {
      if (!this.authenticated(did)) return;
      const song = await this.hooks.get(id);
      if (song?.source) continue;
      if (song?.visibility === "friends") { await this.share(id, [did]); await this.delivery.wait(did, id); }
    }
    for (const id of new Set([...(this.hooks.previous?.(did) ?? []), ...(this.offered.get(did) ?? [])])) {
      const song = await this.hooks.get(id);
      if (!song || song.visibility !== "friends") await this.revoke(id, [did]);
    }
  }

  async share(id: string, dids: string[]): Promise<void> {
    const song = await this.hooks.get(id);
    if (!song || song.visibility !== "friends" || song.source || !await this.hooks.enabled()) return;
    await Promise.all(dids.map(did => this.delivery.enqueue(did, id, async ready => {
      if (!await this.canSend(did, id)) throw new AppError("errAiSongShareEnded");
      const outgoing = await this.prepare(song);
      if (!outgoing || !await this.canSend(did, id)) throw new AppError("errAiSongShareEnded");
      outgoing.offer = { ...outgoing.offer, title: song.title };
      if (!ready(outgoing.offer.revision)) return;
      const offered = this.offered.get(did) ?? new Set<string>();
      offered.add(id); this.offered.set(did, offered); this.hooks.offered?.(did, id);
      await this.send(did, { t: "ai-song-offer", v: 1, offer: outgoing.offer });
    })));
  }

  private prepare(song: ShareableSong): Promise<Outgoing | undefined> {
    const id = song.id;
    const cached = this.outgoing.get(id);
    if (cached && cached.expires >= Date.now()) return Promise.resolve(cached);
    const pending = this.preparing.get(id);
    if (pending) return pending;
    const task = (async () => {
      const bytes = await this.hooks.read(song.partId);
      if (!bytes || bytes.length !== song.bytes || bytes.length > SONG_MAX_BYTES) return;
      const sha256 = await songHash(bytes);
      if (song.id !== `ai:${sha256}` || song.partId !== `f:${sha256}`) return;
      const { key, box } = await encryptSong(bytes);
      let cid = "";
      try { cid = await this.withDeadline(this.hooks.store(box)); } catch { /* Pair room fragments remain available. */ }
      const offer: SongOffer = { id, title: song.title, mime: song.mime, bytes: bytes.length, sha256, key, cid, revision: this.revisions.sender(id, false) };
      const outgoing = { offer, box, expires: Date.now() + 10 * 60_000 };
      if (this.outgoing.size >= 8) {
        const evict = [...this.outgoing.keys()].find(key => !this.delivery.pinned(key));
        if (evict) this.outgoing.delete(evict);
      }
      this.outgoing.set(id, outgoing);
      return outgoing;
    })().finally(() => this.preparing.delete(id));
    this.preparing.set(id, task);
    return task;
  }

  async revoke(id: string, dids: string[]): Promise<void> {
    this.delivery.cancel(undefined, id);
    this.outgoing.delete(id);
    const revision = this.revisions.sender(id, true);
    for (const did of dids) if (this.authenticated(did) &&
      (this.offered.get(did)?.has(id) || this.hooks.previous?.(did).includes(id))) await this.send(did, { t: "ai-song-revoke", v: 1, id, revision });
  }

  async receive(did: string, message: SongMessage): Promise<void> {
    if (!this.authenticated(did)) return;
    const id = message.t === "ai-song-offer" ? message.offer.id : message.id;
    const key = `${did}\n${id}`;
    if (message.t === "ai-song-ack") { this.delivery.acknowledge(did, id, message.revision, message.status); return; }
    if (message.t === "ai-song-revoke") {
      if (!this.revisions.accept(did, id, message.revision, true)) return;
      this.discard(key);
      await this.hooks.revoke(did, id);
      return;
    }
    if (message.t === "ai-song-fetch") {
      const outgoing = this.outgoing.get(id);
      if (!outgoing || outgoing.expires < Date.now() || !await this.canSend(did, id)) return;
      if (message.offset >= outgoing.box.length) return;
      const fragment = outgoing.box.subarray(message.offset, message.offset + SONG_FRAGMENT_BYTES);
      await this.send(did, { t: "ai-song-chunk", v: 1, id, offset: message.offset, data: encodeSongBytes(fragment) });
      return;
    }
    if (message.t === "ai-song-offer") {
      const previous = this.offerQueues.get(did) ?? Promise.resolve();
      const admission = previous.catch(() => {}).then(() => this.admit(did, key, message.offer));
      this.offerQueues.set(did, admission);
      let admitted: Incoming | undefined;
      try { admitted = await admission; }
      finally { if (this.offerQueues.get(did) === admission) this.offerQueues.delete(did); }
      const incoming = admitted;
      if (!incoming || this.incoming.get(key) !== incoming) return;
      if (!incoming.reservation) {
        try { await this.withDeadline(incoming.pending!, incoming.abort.signal, 0); } catch { /* Previous work may fail during handoff. */ }
        if (this.incoming.get(key) !== incoming) return;
        incoming.reservation = this.reserve(did, incoming.offer);
        if (!incoming.reservation) { this.discard(key); await this.busy(did, incoming.offer); return; }
      }
      if (incoming.offer.cid) {
        const reservation = incoming.reservation;
        incoming.retrieving = true;
        const pending = this.hooks.retrieve(incoming.offer.cid, incoming.abort.signal);
        incoming.pending = pending;
        const settled = () => {
          if (incoming.pending === pending) incoming.pending = undefined;
          if (incoming.reservation === reservation) incoming.retrieving = false;
          if (incoming.reservation !== reservation || this.incoming.get(key) !== incoming) this.reservations.delete(reservation);
        };
        void pending.then(settled, settled);
        try {
          const box = await this.withDeadline(pending, incoming.abort.signal);
          if (box) { incoming.pending = this.finish(did, key, incoming, box); await incoming.pending; return; }
        } catch { /* A CID may be available only on the publishing node. */ }
        if (this.incoming.get(key) !== incoming) return;
        if (incoming.retrieving) {
          // Native shared-node reads lack cancellation. Charge late results until settlement.
          const fallback = this.reserve(did, incoming.offer);
          if (fallback) {
            incoming.reservation = fallback;
            incoming.retrieving = false;
          } else {
            // Full-size transfers hand off their budget only when the native read releases it.
            try {
              const box = await this.withDeadline(pending, incoming.abort.signal, 0);
              if (box) { incoming.pending = this.finish(did, key, incoming, box); await incoming.pending; return; }
            } catch { /* Rejected reads can use the original reservation for fragments. */ }
            if (this.incoming.get(key) !== incoming) return;
          }
        }
      }
      if (this.incoming.get(key) === incoming) await this.request(did, key, incoming);
      return;
    }
    if (!await this.hooks.enabled()) return;
    const incoming = this.incoming.get(key);
    if (!incoming || incoming.retrieving || !incoming.reservation) return;
    if (message.offset !== incoming.offset) return;
    const bytes = decodeSongBytes(message.data);
    if (bytes.length !== Math.min(SONG_FRAGMENT_BYTES, incoming.offer.bytes + 28 - incoming.offset)) { this.discard(key); return; }
    clearTimeout(incoming.timer);
    incoming.bytes ??= new Uint8Array(incoming.offer.bytes + 28);
    incoming.bytes.set(bytes, incoming.offset);
    incoming.offset += bytes.length;
    incoming.retries = 0;
    if (incoming.offset === incoming.bytes.length) {
      try { incoming.pending = this.finish(did, key, incoming, incoming.bytes); await incoming.pending; } catch { this.discardCurrent(key, incoming); }
    } else await this.request(did, key, incoming);
  }

  private async admit(did: string, key: string, offer: SongOffer): Promise<Incoming | undefined> {
    if (!await this.hooks.enabled() || !this.authenticated(did)) return;
    const existing = this.incoming.get(key);
    if (existing && offer.revision <= existing.offer.revision) return;
    const accepted = this.revisions.accept(did, offer.id, offer.revision, false);
    if (!accepted) return;
    this.discard(key);
    const pending = existing && (existing.retrieving || existing.processing || !existing.reservation) ? existing.pending : undefined;
    const reservation = pending ? undefined : this.reserve(did, offer);
    if (!reservation && !pending) { await this.busy(did, offer); return; }
    const incoming: Incoming = { offer, reoffer: accepted.reoffer === true, reservation,
      abort: new AbortController(), retrieving: false, processing: false, pending, offset: 0, retries: 0 };
    this.incoming.set(key, incoming);
    return incoming;
  }
  private reserve(did: string, offer: SongOffer): Reservation | undefined {
    const bytes = offer.bytes + 28;
    let total = bytes, sender = bytes;
    for (const reservation of this.reservations) {
      total += reservation.bytes;
      if (reservation.did === did) sender += reservation.bytes;
    }
    // Reserve the encryption envelope as well as the supported 32 MiB song payload.
    if (this.reservations.size >= 2 || total > 2 * (SONG_MAX_BYTES + 28) || sender > SONG_MAX_BYTES + 28) return;
    const reservation = { did, bytes };
    this.reservations.add(reservation);
    return reservation;
  }
  private busy(did: string, offer: SongOffer): Promise<void> {
    return this.send(did, { t: "ai-song-ack", v: 1, id: offer.id, revision: offer.revision, status: "busy" });
  }

  disconnect(did?: string): void {
    this.delivery.cancel(did);
    for (const key of this.incoming.keys()) if (!did || key.startsWith(`${did}\n`)) this.discard(key);
    if (!did) this.outgoing.clear();
  }
  private async canSend(did: string, id: string): Promise<boolean> {
    if (!this.authenticated(did) || !await this.hooks.enabled()) return false;
    const song = await this.hooks.get(id);
    return this.authenticated(did) && song?.visibility === "friends" && !song.source;
  }
  private discard(key: string): void {
    const incoming = this.incoming.get(key);
    if (!incoming) return;
    clearTimeout(incoming.timer);
    incoming.abort.abort();
    incoming.bytes = undefined;
    if (!incoming.retrieving && !incoming.processing && incoming.reservation) this.reservations.delete(incoming.reservation);
    this.incoming.delete(key);
  }
  private discardCurrent(key: string, incoming: Incoming): void {
    if (this.incoming.get(key) === incoming) this.discard(key);
  }
  private async request(did: string, key: string, incoming: Incoming): Promise<void> {
    if (this.incoming.get(key) !== incoming || !this.authenticated(did) || !await this.hooks.enabled()) { this.discardCurrent(key, incoming); return; }
    if (this.incoming.get(key) !== incoming || !this.authenticated(did)) return;
    const offset = incoming.offset;
    try { await this.send(did, { t: "ai-song-fetch", v: 1, id: incoming.offer.id, offset }); }
    catch {
      if (incoming.offset === offset) this.discardCurrent(key, incoming);
      return;
    }
    if (this.incoming.get(key) !== incoming || incoming.processing || incoming.offset !== offset) return;
    incoming.timer = setTimeout(() => {
      if (++incoming.retries > 3) { this.discardCurrent(key, incoming); return; }
      void this.request(did, key, incoming).catch(() => this.discardCurrent(key, incoming));
    }, 1000);
  }
  private async finish(did: string, key: string, incoming: Incoming, box: Uint8Array): Promise<void> {
    if (this.incoming.get(key) !== incoming) return;
    incoming.processing = true;
    try {
      const bytes = await decryptSong(incoming.offer, box);
      const current = () => this.incoming.get(key) === incoming && this.authenticated(did);
      if (!current() || !await this.hooks.enabled() || !current()) { this.discardCurrent(key, incoming); return; }
      await this.hooks.receive(did, this.name(did), incoming.offer, bytes, current, incoming.reoffer);
      if (current()) {
        this.revisions.delivered(did, incoming.offer.id, incoming.offer.revision);
        await this.send(did, { t: "ai-song-ack", v: 1, id: incoming.offer.id, revision: incoming.offer.revision, status: "done" });
      }
      this.discardCurrent(key, incoming);
    } finally {
      incoming.processing = false;
      if (this.incoming.get(key) !== incoming && incoming.reservation) this.reservations.delete(incoming.reservation);
    }
  }
  private async withDeadline<T>(pending: Promise<T>, signal?: AbortSignal, timeoutMs = 10_000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try { return await Promise.race([pending, new Promise<never>((_, reject) => {
      abort = () => reject(new AppError("errAiSongTransferAborted"));
      if (signal?.aborted) { abort(); return; }
      signal?.addEventListener("abort", abort, { once: true });
      if (timeoutMs) timer = setTimeout(() => reject(new AppError("errAiSongTransferTimeout")), timeoutMs);
    })]); }
    finally { clearTimeout(timer); if (abort) signal?.removeEventListener("abort", abort); }
  }
}
