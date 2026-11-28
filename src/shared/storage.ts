import type { LibraryEntry, PeerState, Recommendation, Track } from "../core/types";
import type { NetworkStatus, PlaySource } from "./messages";
import { defaultAiSettings, parseAiSettings } from "./ai-config";
import type { AiSettings, AiStatus, AiTagCache } from "./ai-config";

export interface Settings {
  displayName: string;
  shareByDefault: boolean;
  overlayEnabled: boolean;
  overlayHiddenSites: string[];
  openPlayerInForeground: boolean;
  autoImport: boolean;
  spotifyClientId: string;
  ai: AiSettings;
}

export interface PlayerState {
  queue: Track[];
  queueIndex: number;
  source: PlaySource;
}

export interface OverlayUi {
  x: number;
  y: number;
  minimized: boolean;
}

export interface SpotifyAuth {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface LocalData {
  library: LibraryEntry[];
  pendingNowPlayingEventId?: string;
  peers: Record<string, PeerState>;
  recommendations: Recommendation[];
  settings: Settings;
  overlayVisibilityTokens: Record<string, string>;
  player: PlayerState;
  overlayUi?: OverlayUi;
  nodeId?: string;
  spotifyAuth?: SpotifyAuth;
  onlinePeerIds: string[];
  network: NetworkStatus;
  publishRevision?: { digest: string; rev: number };
  aiStatus?: AiStatus;
  aiRequestTimes?: number[];
  aiTagCache?: AiTagCache;
}

export const defaultSettings: Settings = {
  displayName: "名無しのリスナー",
  shareByDefault: false,
  overlayEnabled: true,
  overlayHiddenSites: [],
  openPlayerInForeground: true,
  autoImport: true,
  spotifyClientId: "",
  ai: defaultAiSettings,
};

export const defaultPlayer: PlayerState = { queue: [], queueIndex: -1, source: "mix" };

export const MAX_OVERLAY_HIDDEN_SITES = 200;

const hostnamePattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?$/i;

export function overlaySiteFromUrl(value: string | undefined): string | undefined {
  if (!value || !URL.canParse(value)) return;
  const url = new URL(value);
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return;
  const host = url.hostname.replace(/\.+$/, "");
  if (host.startsWith("[") || (host.length <= 253 && hostnamePattern.test(host))) return host;
}

export function normalizeOverlaySite(value: unknown): string | undefined {
  if (typeof value !== "string" || !value || /[\s/?#@]/.test(value)) return;
  const url = `https://${value}/`;
  return URL.canParse(url) ? overlaySiteFromUrl(url) : undefined;
}

function readOverlayHiddenSites(value: unknown): string[] {
  const sites = new Set<string>();
  if (Array.isArray(value)) {
    for (const item of value) {
      const host = normalizeOverlaySite(item);
      if (host) sites.add(host);
      if (sites.size >= MAX_OVERLAY_HIDDEN_SITES) break;
    }
  }
  return [...sites];
}

export async function readLocal(): Promise<LocalData> {
  const stored = await chrome.storage.local.get<Partial<LocalData>>();
  let ai = defaultAiSettings;
  try { if (stored.settings?.ai) ai = parseAiSettings(stored.settings.ai); } catch { /* Use the disabled default. */ }
  return {
    library: [],
    peers: {},
    recommendations: [],
    player: defaultPlayer,
    onlinePeerIds: [],
    network: "offline",
    ...stored,
    settings: { ...defaultSettings, ...stored.settings, overlayHiddenSites: readOverlayHiddenSites(stored.settings?.overlayHiddenSites), ai },
    overlayVisibilityTokens: stored.overlayVisibilityTokens ?? {},
  };
}

export async function writeLocal(patch: Partial<LocalData>): Promise<void> {
  const entries = Object.entries(patch);
  const values = Object.fromEntries(entries.filter(([, value]) => value !== undefined));
  const removed = entries.filter(([, value]) => value === undefined).map(([key]) => key);
  if (Object.keys(values).length) await chrome.storage.local.set(values);
  if (removed.length) await chrome.storage.local.remove(removed);
}
