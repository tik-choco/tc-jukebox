import type { LibraryEntry, PeerState, Recommendation, Track } from "../core/types";
import type { NetworkStatus, PlaySource } from "./messages";
import { defaultAiSettings, parseAiSettings } from "./ai-config";
import type { AiSettings, AiStatus, AiTagCache } from "./ai-config";

export interface Settings {
  displayName: string;
  shareByDefault: boolean;
  overlayEnabled: boolean;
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
  openPlayerInForeground: true,
  autoImport: true,
  spotifyClientId: "",
  ai: defaultAiSettings,
};

export const defaultPlayer: PlayerState = { queue: [], queueIndex: -1, source: "mix" };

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
    settings: { ...defaultSettings, ...stored.settings, ai },
  };
}

export async function writeLocal(patch: Partial<LocalData>): Promise<void> {
  const entries = Object.entries(patch);
  const values = Object.fromEntries(entries.filter(([, value]) => value !== undefined));
  const removed = entries.filter(([, value]) => value === undefined).map(([key]) => key);
  if (Object.keys(values).length) await chrome.storage.local.set(values);
  if (removed.length) await chrome.storage.local.remove(removed);
}
