/** 全 TC Jukebox ピアが参加する共通ルーム ID。全ピアが同じ値を使う。 */
export const JUKEBOX_ROOM_ID = "tc-jukebox";

/** ワイヤの互換性、ベクトル、または座標が変わるときに上げる。 */
export const PROTOCOL_VERSION = 4;

/** 高次元の好みベクトルの次元数 (タグの feature hashing 先)。 */
export const FEATURE_DIM = 256;

export const FEATURE_WEIGHTS = Object.freeze({
  exactOrUnresolvedTag: 1,
  partialTag: 0.7,
  parentTag: 0.5,
  artist: 0.6,
  knownPosition: 0.85,
  projectedPosition: 0.15,
  unknownPosition: 0.5,
  projectionScale: 0.4,
});

export const PROJECTION_SEED = 20261127;

/** 好み座標 (-1..1) を mistlib のワールド座標へ拡大する係数。 */
export const WORLD_SCALE = 100;

/** mistlib の AOI 半径 (ワールド単位)。好み空間でこの距離以内のピアを「近くのピア」とする。 */
export const AOI_RANGE = 45;

/** 1 メッセージで共有する曲数の上限 (mistlib maxMessageBytes=64KB に収める)。 */
export const MAX_SHARED_TRACKS = 150;

/** GLOBAL ピアの保存件数の上限。古い lastSeen から削除する。 */
export const MAX_STORED_PEERS = 100;

/** ピア情報を保持する期間。 */
export const PEER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
