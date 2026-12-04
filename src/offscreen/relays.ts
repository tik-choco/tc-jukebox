import { mistSignalingConfig } from "@tik-choco/mistseed/signaling";
import { diagnosticFetch } from "../shared/diagnostic-fetch";
export const RELAY_LIST_URL = "https://data.tik-choco.com/server/relays.json";
export const FALLBACK_RELAYS = [
  "wss://nostr.fediverse.jp",
  "wss://relay-jp.nostr.wirednet.jp",
  "wss://relay.primal.net",
];
const MAX_RELAYS = 16;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

function isAllowedRelay(url: URL): boolean {
  if (url.username || url.password || url.href.includes("#")) return false;
  if (url.protocol === "wss:") return true;
  return url.protocol === "ws:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * 有効な wss:// とループバック ws:// を重複なく抽出し、ループバックを優先して最大 16 件を返す。
 */
export function filterRelays(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const loopback: string[] = [];
  const remote: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    let url: URL;
    try {
      url = new URL(item);
    } catch {
      continue;
    }
    if (!isAllowedRelay(url)) continue;
    // 末尾スラッシュの有無による差異を同一リレーとして扱う
    const key = url.href.replace(/\/+$/, "");
    if (seen.has(key)) continue;
    const group = LOOPBACK_HOSTS.has(url.hostname) ? loopback : remote;
    if (group.length === MAX_RELAYS) continue;
    seen.add(key);
    group.push(item);
    if (loopback.length === MAX_RELAYS) return loopback;
  }
  return [...loopback, ...remote].slice(0, MAX_RELAYS);
}

/**
 * リレー一覧を取得し、利用可能なリレー URL (wss:// およびループバック ws://) の配列を返す。失敗時や空結果時は既定リストのコピーを返す。
 */
export async function resolveRelays(
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5000,
): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => { controller.abort(new DOMException("Relay list deadline exceeded", "TimeoutError")); }, timeoutMs);
  try {
    const res = await diagnosticFetch(RELAY_LIST_URL, {
      cache: "no-store",
      signal: controller.signal,
    }, fetchImpl);
    if (!res.ok) return [...FALLBACK_RELAYS];
    const data: unknown = await res.json();
    const filtered = filterRelays(data);
    return filtered.length > 0 ? filtered : [...FALLBACK_RELAYS];
  } catch {
    return [...FALLBACK_RELAYS];
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveRelaySignaling(fetchImpl: typeof fetch = fetch) {
  const { signaling } = mistSignalingConfig();
  signaling.nostr.relays = await resolveRelays(fetchImpl);
  return signaling;
}
