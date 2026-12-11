import { localizedError } from "../shared/localized-message";
import { assertPlaylistStoreReadable } from "../shared/storage";
import type { LocalData } from "../shared/storage";
import type { RecordStore } from "../shared/record-store";

type StoreKey = "smartPlaylistsV1" | "radioStationsV1";
export type StoreVaultResult<T> = { ok: true; state: RecordStore<T>; revision: string } | { ok: true };
interface StoreVaultOptions<T> {
  key: StoreKey;
  snapshotType: string;
  empty(): RecordStore<T>;
  parse(value: unknown): RecordStore<T>;
  prune(store: RecordStore<T>): RecordStore<T>;
  protect(base: RecordStore<T>, current: RecordStore<T>, merged: RecordStore<T>): RecordStore<T>;
}
/** Serves one synced record store to its separate vault app: snapshots, then applies merged states without losing later local edits. */
export function createStoreVaultBridge<T>(deps: { getData(): LocalData; save(patch: Partial<LocalData>): Promise<void> }, options: StoreVaultOptions<T>) {
  const snapshots = new Map<string, RecordStore<T>>();
  return {
    async handle(request: { type: string; state?: unknown; revision?: string }): Promise<StoreVaultResult<T>> {
      const data = deps.getData();
      assertPlaylistStoreReadable(data, options.key);
      const current = options.parse(data[options.key] ?? options.empty());
      if (request.type === options.snapshotType) {
        const revision = crypto.randomUUID();
        snapshots.set(revision, structuredClone(current));
        if (snapshots.size > 2) snapshots.delete(snapshots.keys().next().value!);
        return { ok: true, state: current, revision };
      }
      const base = typeof request.revision === "string" ? snapshots.get(request.revision) : undefined;
      if (!base) throw localizedError("vaultErrorRefresh");
      const merged = options.parse(options.prune(options.protect(base, current, options.parse(request.state))));
      if (JSON.stringify(current) !== JSON.stringify(merged)) await deps.save({ [options.key]: merged } as Partial<LocalData>);
      snapshots.delete(request.revision!);
      return { ok: true };
    },
    reset() { snapshots.clear(); },
  };
}
