/** 曲のメタデータ。ID は `yt:<videoId>` を正とし、YouTube 未解決の曲は `sp:<spotifyId>` を仮 ID にする。 */
export interface Track {
  id: string;
  title: string;
  artist: string;
  album?: string;
  youtubeId?: string;
  /** Content-addressed audio stored in the extension's parts database. */
  localAudioId?: string;
  spotifyId?: string;
  artwork?: string;
  durationSec?: number;
  /** ジャンル・ムードなどのタグ。小文字に正規化済み。 */
  tags: string[];
}

/** 自分のライブラリ内の 1 曲。再生・スキップ・いいねを記録する。 */
export interface LibraryEntry {
  track: Track;
  /** Tags entered by this listener. Missing provenance means no tags are eligible for GLOBAL. */
  listenerTags?: string[];
  /** 補完や統合前の識別キー。ローカル照合専用で、最大 16 件保持する。 */
  aliasKeys?: string[];
  /** Video ID from a YouTube link explicitly supplied by the user. */
  userYouTubeId?: string;
  liked: boolean;
  /** 明示的に「好みでない」とした曲。推薦から外す。 */
  disliked: boolean;
  plays: number;
  skips: number;
  addedAt: number;
  /** 永続保存用の更新時刻。旧データは addedAt を基準に移行する。 */
  updatedAt?: number;
  lastPlayedAt?: number;
  /** 登録不要のメタ情報補完を完了した日時。未設定なら補完待ち。 */
  metaCheckedAt?: number;
  /** AI によるタグ候補の確認が完了した日時。 */
  aiCheckedAt?: number;
  /** AI による曲名候補の確認が完了した日時。 */
  aiNameCheckedAt?: number;
  /** 未確認の曲名候補と、次に iTunes 照合を行う時刻。 */
  aiNameLookup?: { artist: string; title: string; failures: number; retryAt: number };
  /** 動画タイトルの分割に失敗し、チャンネル名をアーティストとして保存した曲。 */
  aiTitleFallback?: boolean;
  /** 曲名候補の照合に使う、整形前の動画情報。 */
  aiVideoSource?: { title: string; channel: string; durationSec?: number };
  /** 旧バージョンの YouTube 検索結果。 */
  youtubeLookup?: "not-found" | { failures: number; retryAt: number };
  /** 自動取り込み元の音楽サイト名。 */
  source?: string;
  /** P2P で他のピアへ共有するか。 */
  shared: boolean;
  /** フレンド用ライブラリの共有から除外する。 */
  friendHidden?: boolean;
}

export type Vec3 = [number, number, number];

/** ピアに公開する好みプロファイル。 */
export interface TasteProfile {
  /** 高次元の好みベクトル (FEATURE_DIM 次元, L2 正規化済み)。 */
  vector: number[];
  /** 3 次元に削減した好み座標。mistlib の位置としても使う。 */
  position: Vec3;
}

/** ピアが共有した曲。rating は 0..1 (いいね=1, 再生のみ=再生回数に応じて 0.3〜0.7)。 */
export interface SharedTrack {
  track: Track;
  rating: number;
}

export interface PeerState {
  id: string;
  name: string;
  profile: TasteProfile;
  tracks: SharedTrack[];
  lastSeen: number;
  /** mistlib の AOI(好み空間で近い範囲) に入っているか。 */
  nearby: boolean;
}

export type RecommendationReason =
  | { type: "peer-likes"; count: number }
  | { type: "similar-peer"; peerId: string; name?: string }
  | { type: "shared-tags"; tags: string[] }
  | { type: "friend-liked"; name: string }
  | string;

export interface Recommendation {
  track: Track;
  score: number;
  /** この曲をいいねしたピアの数。 */
  likedBy: number;
  reasons: RecommendationReason[];
}
