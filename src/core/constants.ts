/** 全 TC Jukebox ユーザーが参加する共通ルーム ID。拡張機能・Web 版で必ず同じ値を使う。 */
export const JUKEBOX_ROOM_ID = "tc-jukebox";

/**
 * tik-choco アプリ群が共有する Nostr シグナリング名前空間 (tc-chat / tc-news などと同じ値)。
 * 秘密情報ではない。異なる値にするとピア発見が別の島に分断される。
 */
export const MIST_INVITE_SALT = "tik-choco-v1";
export const MIST_INVITE_CODE = "tik-choco-public-v1";

/** ワイヤプロトコルのバージョン。互換性のない変更で上げる。 */
export const PROTOCOL_VERSION = 1;

/** 高次元の好みベクトルの次元数 (タグの feature hashing 先)。 */
export const FEATURE_DIM = 64;

/** 好み座標 (-1..1) を mistlib のワールド座標へ拡大する係数。 */
export const WORLD_SCALE = 100;

/** mistlib の AOI 半径 (ワールド単位)。好み空間でこの距離以内のピアを「近くのピア」とする。 */
export const AOI_RANGE = 45;

/** 1 メッセージで共有する曲数の上限 (mistlib maxMessageBytes=64KB に収める)。 */
export const MAX_SHARED_TRACKS = 150;

/** ピア情報を保持する期間。 */
export const PEER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
