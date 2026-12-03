import { localizedMessage as t } from "../shared/localized-message";
import { useEffect, useRef, useState } from "preact/hooks";

export const DELETE_UNDO_MS = 8000;
type Removal = { key: string; name: string; commit: () => Promise<boolean>; timer?: ReturnType<typeof setTimeout>; committing?: boolean };

/** Keep the original record intact until the undo window expires. */
export function useUndoDelete() {
  const entries = useRef(new Map<string, Removal>());
  const [hidden, setHidden] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), DELETE_UNDO_MS);
    return () => clearTimeout(timer);
  }, [message]);
  const refresh = () => setHidden([...entries.current.keys()]);
  const activeRemoval = entries.current.get(hidden[0]);
  // Each deletion receives its full undo window while its notice is visible.
  useEffect(() => {
    const entry = activeRemoval;
    if (!entry || entry.timer !== undefined) return;
    entry.timer = setTimeout(async () => {
      entry.committing = true;
      refresh();
      await entry.commit().catch(() => false);
      if (entries.current.get(entry.key) === entry) entries.current.delete(entry.key);
      refresh();
    }, DELETE_UNDO_MS);
    return () => clearTimeout(entry.timer);
  }, [activeRemoval]);
  const remove = (key: string, name: string, commit: () => Promise<boolean>) => {
    if (entries.current.has(key)) return;
    setMessage("");
    entries.current.set(key, { key, name, commit });
    refresh();
  };
  const undo = (key: string) => {
    const entry = entries.current.get(key);
    if (!entry || entry.committing) return;
    clearTimeout(entry.timer);
    entries.current.delete(key);
    setMessage(t("undoDeleteRestored1", entry.name));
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
  const notice = <div class="deletion-notices" aria-live="polite">
    {message && !activeRemoval && <p class="snackbar" role="status">{message}</p>}
    {activeRemoval && <div key={activeRemoval.key} class="playlist-undo snackbar" role="status">
      <span class="snackbar-message">{t("playlistsDeleted", activeRemoval.name)}{" "}{activeRemoval.committing ? t("undoDeleteSavingDeletion") : t("undoDeleteYouCanUndoThisWithin8Seconds")}</span>
      {!activeRemoval.committing && <button class="text" onClick={() => undo(activeRemoval.key)}>{t("overlayUndo")}</button>}
    </div>}
  </div>;
  return { hidden, remove, notice };
}
