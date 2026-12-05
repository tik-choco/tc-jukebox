import type { ListenRoomState } from "../core/listen-together";
import type { Track } from "../core/types";

/** chrome.storage.session key of the room shown in the dashboard. */
export const LISTEN_STORAGE_KEY = "listenTogether";
/** The invite capability stays in extension-origin localStorage, not in extension messages. */
export const LISTEN_INVITE_DISPLAY_KEY = "tc-jukebox:listen-invite-display";

export function listenInviteInputKey(inputId: string): string {
  return `tc-jukebox:listen-invite-input:${inputId}`;
}

export interface ListenView {
  role: "host" | "member";
  /** "waiting": the host has not answered yet or went away. "closed": the host closed the room. */
  status: "connecting" | "waiting" | "synced" | "error" | "closed";
  selfDid: string;
  hostDid: string;
  /** Participants, not including the host. */
  members: string[];
}

/** Sent only while this member knows both the host state and the host clock. */
export interface ListenSync {
  state: ListenRoomState;
  /** Host clock minus local clock. */
  offsetMs: number;
}

export interface ListenPlaybackReport {
  track: Track | null;
  playing: boolean;
  positionMs: number;
  /** Local time at which positionMs was true. */
  at: number;
}

export type ListenCommand = { type: "create" } | { type: "join"; inputId: string } | { type: "leave" };

export type ListenOffscreenRequest = { target: "offscreen"; nodeId: string } & (
  | { type: "listen-command"; command: ListenCommand }
  | ({ type: "listen-playback" } & ListenPlaybackReport)
);

export type ListenDashboardRequest =
  | { type: "listen-create" | "listen-leave" }
  | { type: "listen-join"; inputId: string };
