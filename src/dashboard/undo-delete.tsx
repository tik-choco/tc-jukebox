import { useEffect, useRef, useState } from "preact/hooks";

export const DELETE_UNDO_MS = 8000;
type Removal = { key: string; name: string; commit: () => Promise<boolean>; timer: ReturnType<typeof setTimeout>; committing?: boolean };

/** Keep the original record intact until the undo window expires. */
export function useUndoDelete() {
  const entries = useRef(new Map<string, Removal>());
  const [hidden, setHidden] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const refresh = () => setHidden([...entries.current.keys()]);
  const remove = (key: string, name: string, commit: () => Promise<boolean>) => {
    if (entries.current.has(key)) return;
    setMessage("");
    const timer = setTimeout(async () => {
      const entry = entries.current.get(key);
      if (!entry) return;
      entry.committing = true;
      refresh();
      await entry.commit();
      entries.current.delete(key);
      refresh();
    }, DELETE_UNDO_MS);
    entries.current.set(key, { key, name, commit, timer });
    refresh();
  };
  const undo = (key: string) => {
    const entry = entries.current.get(key);
    if (!entry || entry.committing) return;
    clearTimeout(entry.timer);
    entries.current.delete(key);
    setMessage(`「${entry.name}」を元に戻しました。`);
    refresh();
  };
  useEffect(() => {
    // Leaving the page ends the undo window, so pending deletions are saved instead of dropped.
    const flush = () => {
      for (const entry of entries.current.values()) {
        clearTimeout(entry.timer);
        if (!entry.committing) void entry.commit().catch(() => false);
      }
      entries.current.clear();
    };
    addEventListener("pagehide", flush);
    return () => { removeEventListener("pagehide", flush); flush(); };
  }, []);
  const notice = <div aria-live="polite">{message && <p role="status">{message}</p>}{hidden.map(key => <div key={key} class="playlist-undo panel" role="status">
    「{entries.current.get(key)?.name}」を削除しました。{entries.current.get(key)?.committing ? "削除を保存中…" : <>8 秒以内に<button onClick={() => undo(key)}>元に戻す</button></>}
  </div>)}</div>;
  return { hidden, remove, notice };
}
