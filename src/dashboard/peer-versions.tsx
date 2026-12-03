import { localizedMessage as t } from "../shared/localized-message";
import { useEffect, useState } from "preact/hooks";

export function PeerVersionCounts() {
  const [counts, setCounts] = useState<{ version: number; count: number }[]>([]);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const result = await chrome.runtime.sendMessage({ target: "background", type: "peer-version-counts" });
        if (active && Array.isArray(result)) setCounts(result);
      } catch { if (active) setCounts([]); }
    };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 10_000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  const total = counts.reduce((sum, item) => sum + item.count, 0);
  return <p class="description" aria-live="polite">{t("peerVersionsPeersOnOtherVersions")}{total}{t("peerVersionsPeers")}{total > 0 && ` (${counts.map(item => t("peerVersionsV12Peers", item.version, item.count)).join("、")})`}</p>;
}
