import { FEATURE_DIM, MAX_SHARED_TRACKS, PROTOCOL_VERSION } from "./constants";
import { normalizeTags } from "./features";
import type { SharedTrack, TasteProfile, Track, Vec3 } from "./types";

/**
 * mistlib 上のワイヤプロトコル (JSON, DELIVERY_RELIABLE)。
 *
 *  hello    : 参加時・好み変化時・定期的にブロードキャスト。好みプロファイル・共有リストの版番号と曲数
 *  list-req : 相手の共有リストを要求 (版番号が変わった、または未取得のとき)
 *  list     : 共有リスト本体 (宛先指定で返信)
 *
 * 受信データは常に信用せず sanitize* で型・長さ・URL を検査してから使う。
 */
export type WireMessage =
  | { t: "hello"; v: number; profile: TasteProfile; rev: number; count: number }
  | { t: "list-req"; v: number }
  | { t: "list"; v: number; rev: number; tracks: SharedTrack[] };

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const SP_ID = /^[A-Za-z0-9]{22}$/;
/** 任意ホストの画像は追跡ピクセルになり得るので、公式 CDN だけ許可する。 */
const ARTWORK_HOSTS = [
  /^i\.ytimg\.com$/, /^i[0-9]?\.ytimg\.com$/, /^i\.scdn\.co$/, /^[a-z0-9-]+\.spotifycdn\.com$/,
  /^is[1-5]-ssl\.mzstatic\.com$/, /^i1\.sndcdn\.com$/, /^lh3\.googleusercontent\.com$/,
];

const str = (x: unknown, max: number): string | undefined =>
  typeof x === "string" ? x.slice(0, max) : undefined;

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

export function sanitizeArtwork(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return undefined;
    return ARTWORK_HOSTS.some((re) => re.test(u.hostname)) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function sanitizeTrack(raw: unknown): Track | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const youtubeId = typeof r.youtubeId === "string" && YT_ID.test(r.youtubeId) ? r.youtubeId : undefined;
  const spotifyId = typeof r.spotifyId === "string" && SP_ID.test(r.spotifyId) ? r.spotifyId : undefined;
  if (!youtubeId && !spotifyId) return undefined;
  const title = str(r.title, 200)?.trim();
  if (!title) return undefined;
  const tags = Array.isArray(r.tags) ? normalizeTags(r.tags.filter((t): t is string => typeof t === "string")) : [];
  return {
    id: youtubeId ? `yt:${youtubeId}` : `sp:${spotifyId}`,
    title,
    artist: str(r.artist, 120)?.trim() ?? "",
    youtubeId,
    spotifyId,
    artwork: sanitizeArtwork(r.artwork),
    durationSec: finite(r.durationSec) && r.durationSec > 0 && r.durationSec < 36000 ? Math.round(r.durationSec) : undefined,
    tags,
  };
}

export function sanitizeProfile(raw: unknown): TasteProfile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.vector) || r.vector.length !== FEATURE_DIM || !r.vector.every(finite)) return undefined;
  if (!Array.isArray(r.position) || r.position.length !== 3 || !r.position.every(finite)) return undefined;
  const c = (x: number) => Math.max(-1, Math.min(1, x));
  return {
    vector: (r.vector as number[]).map((x) => Math.max(-1, Math.min(1, x))),
    position: (r.position as number[]).map(c) as Vec3,
  };
}

export function decodeWire(payload: unknown): WireMessage | undefined {
  let obj: unknown;
  try {
    if (typeof payload === "string") obj = JSON.parse(payload);
    else if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) obj = JSON.parse(new TextDecoder().decode(payload));
    else obj = payload;
  } catch {
    return undefined;
  }
  if (!obj || typeof obj !== "object") return undefined;
  const m = obj as Record<string, unknown>;
  if (m.v !== PROTOCOL_VERSION) return undefined;
  switch (m.t) {
    case "hello": {
      const profile = sanitizeProfile(m.profile);
      if (!profile || !finite(m.rev) || !finite(m.count)) return undefined;
      return { t: "hello", v: PROTOCOL_VERSION, profile, rev: m.rev, count: m.count };
    }
    case "list-req":
      return { t: "list-req", v: PROTOCOL_VERSION };
    case "list": {
      if (!finite(m.rev) || !Array.isArray(m.tracks)) return undefined;
      const tracks: SharedTrack[] = [];
      for (const raw of m.tracks.slice(0, MAX_SHARED_TRACKS)) {
        const s = raw as Record<string, unknown>;
        const track = sanitizeTrack(s?.track);
        if (!track || !finite(s.rating)) continue;
        tracks.push({ track, rating: Math.max(0, Math.min(1, s.rating)) });
      }
      return { t: "list", v: PROTOCOL_VERSION, rev: m.rev, tracks };
    }
    default:
      return undefined;
  }
}

/** Inspect only a rejected GLOBAL hello's envelope, without accepting its contents. */
export function incompatibleHelloVersion(payload: unknown): number | undefined {
  try {
    if (typeof payload === "string") {
      if (new TextEncoder().encode(payload).byteLength > 65_536) return;
      payload = JSON.parse(payload);
    } else if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) {
      if (payload.byteLength > 65_536) return;
      payload = JSON.parse(new TextDecoder().decode(payload));
    }
    if (!payload || typeof payload !== "object") return;
    const message = payload as Record<string, unknown>;
    if (message.t === "hello" && typeof message.v === "number" && Number.isSafeInteger(message.v)
      && message.v > 0 && message.v !== PROTOCOL_VERSION) return message.v;
  } catch { /* Malformed messages do not contribute to peer counts. */ }
}

export function encodeWire(msg: WireMessage): string {
  return JSON.stringify(msg);
}

/** 送信用に曲情報を必要最小限へ絞る (再生履歴や追加日時は送らない)。 */
export function toWireTrack(t: Track): Track {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    youtubeId: t.youtubeId,
    spotifyId: t.spotifyId,
    artwork: t.artwork,
    durationSec: t.durationSec,
    tags: t.tags.slice(0, 12),
  };
}
