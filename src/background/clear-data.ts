import { AppError } from "../shared/app-error";

export async function deleteExtensionDatabases(factory: IDBFactory | undefined = globalThis.indexedDB): Promise<void> {
  if (!factory) return;
  const names = new Set(["tc-jukebox-parts"]);
  for (const { name } of await factory.databases()) if (name) names.add(name);
  await Promise.all([...names].map(name => new Promise<void>((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new AppError("errClearDataBlocked"));
  })));
}
