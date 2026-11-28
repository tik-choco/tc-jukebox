/** A retained storage handle loses write access as soon as erasure starts. */
export function createPrivateStorage(source: Storage) {
  let generation = 0;
  const captured = generation;
  const isCurrent = () => captured === generation;
  const storage: Storage = {
    get length() { return source.length; },
    key: index => source.key(index),
    getItem: key => source.getItem(key),
    setItem(key, value) { if (isCurrent()) source.setItem(key, value); },
    removeItem(key) { if (isCurrent()) source.removeItem(key); },
    clear() { if (isCurrent()) source.clear(); },
  };
  return { storage, isCurrent, invalidate() { generation++; } };
}
