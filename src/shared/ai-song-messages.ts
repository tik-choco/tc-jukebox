import type { AiSong, AiSongBackup, AiSongVisibility } from "./ai-songs";
import type { AiSettings, AiTaskId } from "./ai-config";
import type { AiConsent } from "./ai-consent";
import type { Consent } from "./consent";
import type { MusicModelEntry } from "./ai-song-response";
import type { AiRpcFailure } from "./ai-errors";

export interface AiSongProgress {
  stage: "polling" | "downloading" | "completed";
  progress?: number;
  bytesReceived: number;
}

export interface AiSongProgressEvent {
  target: "dashboard";
  type: "ai-song-progress";
  requestId: string;
  progress: AiSongProgress;
}

export type AiSongDashboardRequest = { target: "background" } & (
  | { type: "ai-song-cancel" }
  | { type: "ai-song-models"; consentTarget?: string; aiRevision?: string }
  | { type: "ai-song-compose"; requestId?: string; model: string; prompt: string; consentTarget?: string; aiRevision?: string }
  | { type: "ai-song-play" | "ai-song-add-library" | "ai-song-delete"; id: string }
  | { type: "ai-song-rename"; id: string; title: string }
  | { type: "ai-song-visibility"; id: string; visibility: AiSongVisibility }
  | { type: "ai-song-global-share"; id: string; globalShare: boolean }
);

export type AiSongOffscreenRequest = { target: "offscreen" } & (
  | { type: "ai-song-models"; consentTarget?: string; aiRevision?: string }
  | { type: "ai-song-cancel"; requestId: string }
  | { type: "ai-approval-changed" }
  | { type: "ai-song-compose"; requestId: string; model: string; prompt: string; consentTarget: string; aiRevision?: string }
  | { type: "ai-song-share" | "ai-song-revoke"; id: string }
);

export type AiSongInternalRequest = { target: "background" } & (
  | { type: "ai-song-received"; song: AiSong; reoffer?: boolean }
  | { type: "ai-song-revoked"; did: string; id: string }
  | { type: "ai-song-backup"; backup: AiSongBackup }
);

export type AiSongReply = { ok: true; song?: AiSong; models?: string[]; modelEntries?: MusicModelEntry[] }
  | (AiRpcFailure & { structure?: string });

export type AiSongContextQuery = { scope: "ai"; task?: AiTaskId } | { scope: "sharing" } | { scope: "song"; id: string };
export type AiSongContextRequest = { target: "background"; type: "ai-song-context" } & AiSongContextQuery;

export interface AiSongAiContext {
  settings: { ai: AiSettings };
  consent?: Consent;
  aiConsent?: AiConsent;
  httpAllowed: boolean;
  aiRevision?: string;
}

export interface AiSongSharingContext { enabled: boolean; ids: string[] }
export type AiSongContextReply = { ok: true; ai?: AiSongAiContext; song?: AiSong; sharing?: AiSongSharingContext }
  | { ok: false };

export function isAiSongDashboardRequest(request: { type: string }): request is AiSongDashboardRequest {
  return ["ai-song-models", "ai-song-cancel", "ai-song-compose", "ai-song-play", "ai-song-add-library",
    "ai-song-delete", "ai-song-rename", "ai-song-visibility", "ai-song-global-share"].includes(request.type);
}

export function isAiSongInternalRequest(request: { type: string }): request is AiSongInternalRequest {
  return ["ai-song-received", "ai-song-revoked", "ai-song-backup"].includes(request.type);
}
