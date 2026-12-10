import type { Track } from "../core/types";
import type { DashboardResult } from "./messages";

export const MAX_FRIENDS = 50;
export const MAX_FRIEND_TRACKS = 500;
export const MAX_FRIEND_NAME = 40;
export const LISTEN_INVITE_LIFETIME_MS = 10 * 60 * 1000;

export interface FriendTrack {
  track: Track;
  liked: boolean;
  plays: number;
}

export interface FriendLibrary {
  rev: number;
  tracks: FriendTrack[];
  receivedAt: number;
}

export interface FriendInvitePreview {
  did: string;
  name: string;
  exp: number;
}

export interface FriendState {
  friends: { did: string; name: string; addedAt: number; online: boolean }[];
  invites: { id: string; name: string; exp: number; createdAt: number }[];
  pending: { id: string; did: string; name: string; receivedAt: number }[];
  outgoing: { did: string; name: string; status: "pending" | "rejected" | "expired" | "failed" }[];
  libraries: Record<string, FriendLibrary>;
  removed: { did: string; name: string; at: number }[];
  /** Friends who invited this user to listen together. */
  listenInvites?: { did: string; receivedAt: number }[];
}

export function emptyFriendState(): FriendState {
  return { friends: [], invites: [], pending: [], outgoing: [], libraries: {}, removed: [] };
}

export type FriendCommand =
  | { type: "create"; name: string }
  | { type: "revoke"; id: string }
  | { type: "preview"; link: string }
  | { type: "request"; link: string; name: string }
  | { type: "approve" | "reject"; id: string }
  | { type: "remove"; did: string };

export type FriendOffscreenCommand = Exclude<FriendCommand, { type: "preview" | "request" }>
  | { type: "preview"; inputId: string }
  | { type: "request"; inputId: string; name: string };

export type FriendReply =
  | { ok: true; inviteId?: string; invite?: FriendInvitePreview }
  | Extract<DashboardResult, { ok: false }>;

export function shortDid(did: string): string {
  return did.length > 27 ? `${did.slice(0, 18)}…${did.slice(-8)}` : did;
}

export function friendInviteDisplayKey(inviteId: string): string {
  return `tc-jukebox:friend-invite-display:${inviteId}`;
}

export function friendInviteInputKey(inputId: string): string {
  return `tc-jukebox:friend-invite-input:${inputId}`;
}
