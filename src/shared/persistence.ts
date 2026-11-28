import { trackKeys } from "../core/recommender";
import type { LibraryEntry } from "../core/types";
import { pruneLibraryTombstones } from "./library-tombstones";
import { migrateMixStore, mixStoreViews } from "./mixes";
import type { LocalData } from "./storage";
import { portableLibraryEntry } from "./vault-library";
import { VAULT_SETTING_FIELDS } from "./vault-settings-fields";

function content(value: object): string {
  const { updatedAt: _updatedAt, ...fields } = value as { updatedAt?: number };
  return JSON.stringify(fields);
}

function nextTime(now: number, previous = 0, deleted = 0): number {
  return Math.max(now, previous + 1, deleted + 1);
}

/** Called by the serialized background writer for every local mutation. */
export function preparePersistencePatch(data: LocalData, patch: Partial<LocalData>, now = Date.now()): Partial<LocalData> {
  const next = { ...patch };
  if (patch.library) {
    const previous = new Map(data.library.map(entry => [trackKeys(entry.track)[0], entry]));
    const deleted = { ...data.libraryDeleted };
    next.library = patch.library.map(entry => {
      const key = trackKeys(entry.track)[0];
      const old = previous.get(key);
      previous.delete(key);
      if (old === entry) return entry;
      if (old && content(portableLibraryEntry(old)) === content(portableLibraryEntry(entry))) {
        return { ...entry, updatedAt: old.updatedAt };
      }
      const updated: LibraryEntry = {
        ...entry, updatedAt: Math.max(entry.addedAt, nextTime(
          old ? now : Math.max(now, data.libraryPrunedBefore ?? 0),
          old?.updatedAt ?? old?.lastPlayedAt ?? old?.addedAt ?? entry.addedAt, deleted[key],
        )),
      };
      delete deleted[key];
      return updated;
    });
    for (const [key, entry] of previous) {
      deleted[key] = nextTime(now, entry.updatedAt ?? entry.lastPlayedAt ?? entry.addedAt, deleted[key]);
    }
    const pruned = pruneLibraryTombstones(deleted, data.libraryPrunedBefore, now);
    next.libraryDeleted = pruned.deleted;
    next.libraryPrunedBefore = pruned.prunedBefore;
  }
  if (patch.mixes || patch.mixTracks) {
    const previous = data.mixStore ?? migrateMixStore(data.mixes, data.mixTracks);
    const updated = migrateMixStore(patch.mixes ?? data.mixes, patch.mixTracks ?? data.mixTracks);
    updated.deleted = { ...previous.deleted };
    updated.prunedBefore = previous.prunedBefore;
    for (const [id, mix] of Object.entries(updated.items)) {
      const old = previous.items[id];
      mix.updatedAt = old && content(old) === content(mix) ? old.updatedAt ?? old.createdAt
        : nextTime(now, old?.updatedAt ?? old?.createdAt, updated.deleted[id]);
      delete updated.deleted[id];
    }
    for (const [id, mix] of Object.entries(previous.items)) {
      if (!Object.hasOwn(updated.items, id)) updated.deleted[id] = nextTime(now, mix.updatedAt ?? mix.createdAt, updated.deleted[id]);
    }
    next.mixStore = updated;
    Object.assign(next, mixStoreViews(updated));
  }
  if (patch.settings && VAULT_SETTING_FIELDS.some(({ key }) => JSON.stringify(data.settings[key]) !== JSON.stringify(patch.settings![key]))) {
    next.settingsUpdatedAt = nextTime(now, data.settingsUpdatedAt);
  }
  return next;
}

export function changesVaultData(patch: Partial<LocalData>): boolean {
  return ["library", "libraryDeleted", "libraryPrunedBefore", "playlists", "mixStore", "settingsUpdatedAt", "aiSongs"].some(key => Object.hasOwn(patch, key));
}
