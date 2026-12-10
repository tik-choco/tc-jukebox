import { AppError } from "../shared/app-error";

export interface SongRevision { revision: number; revoked: boolean; reoffer?: boolean }
type Store = Pick<Storage, "getItem" | "setItem">;

/** These records stay alongside friend capabilities in the private origin store. */
export class SongRevisions {
  private readonly memory = new Map<string, SongRevision>();
  constructor(private readonly storage?: Store) {}
  private get(key: string): SongRevision | undefined {
    if (this.storage) {
      try {
        const value = JSON.parse(this.storage.getItem(key) ?? "null") as SongRevision | null;
        if (value && Number.isSafeInteger(value.revision) && value.revision >= 1 && typeof value.revoked === "boolean") return value;
      } catch { /* Invalid local records never become wire input. */ }
      return;
    }
    return this.memory.get(key);
  }
  private set(key: string, value: SongRevision): void {
    if (this.storage) this.storage.setItem(key, JSON.stringify(value));
    else this.memory.set(key, value);
  }
  sender(id: string, revoked: boolean): number {
    const key = `tc-jukebox:ai-song-version:${id}`, prior = this.get(key);
    const revision = prior ? prior.revision + Number(prior.revoked !== revoked) : 1;
    if (!Number.isSafeInteger(revision)) throw new AppError("errAiSongRevisionLimit");
    this.set(key, { revision, revoked });
    return revision;
  }
  accept(did: string, id: string, revision: number, revoked: boolean): SongRevision | undefined {
    const key = `tc-jukebox:ai-song-received-version:${did}:${id}`, prior = this.get(key);
    if (prior && (revision < prior.revision || (revision === prior.revision && prior.revoked && !revoked))) return;
    const value = { revision, revoked, reoffer: !revoked && !!prior && (prior.reoffer || prior.revoked && revision > prior.revision) };
    this.set(key, value);
    return value;
  }
  delivered(did: string, id: string, revision: number): void {
    const key = `tc-jukebox:ai-song-received-version:${did}:${id}`, prior = this.get(key);
    if (prior?.revision === revision && !prior.revoked) this.set(key, { ...prior, reoffer: false });
  }
}
