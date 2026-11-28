# TC Jukebox アーキテクチャ

好みが近い人の曲リストを P2P (mistlib) で共有し、協調フィルタリングで知らない曲を推薦する Chrome 拡張機能 (Manifest V3)。
音源は扱わず、再生は YouTube の公式ページを拡張機能が開いて操作する。閲覧中のページ右下にドラッグ可能なミニプレーヤーを常駐させる。

## 全体構成

```text
 [任意のWebページ]                         [YouTube 再生タブ (拡張が開く)]
  content/overlay.ts                         content/youtube.ts
  ミニプレーヤー (Shadow DOM)                 <video> の再生/一時停止/シーク/終了検知
        │ Port "overlay"                          │ Port "yt"
        ▼                                         ▼
 ┌──────────────── background/index.ts (service worker) ────────────────┐
 │ 単一の書き込み主体。chrome.storage.local に状態を保存                  │
 │  library / peers / recommendations / settings / player                │
 │  player.ts: キュー・YouTube タブ制御   spotify.ts: メタデータ           │
 │  core/recommender.ts: 推薦計算 (ピア/ライブラリ変化時に debounce 1s)    │
 └───────────────┬───────────────────────────────────────────────────────┘
                 │ chrome.runtime.sendMessage (target: "offscreen"/"background")
                 ▼
  offscreen/offscreen.ts  (chrome.offscreen, reason WEB_RTC)
  MistNode (@tik-choco/mistlib-web beta) — ルーム "tc-jukebox" に参加
        ⇅ Nostr シグナリング + WebRTC (tik-choco 共通名前空間)
  他のピアの TC Jukebox
```

- MV3 の service worker では WebRTC が使えないため、MistNode は offscreen document に置く (拡張機能内で 1 つだけ)。
- シグナリングの relays は `relays.json` を取得して `wss://` とループバック (`localhost` / `127.0.0.1`) の `ws://` に絞って渡す。CSP もこの範囲だけ許可 (取得失敗時は既定 3 件)。
- dashboard.html (拡張機能アイコンのクリックで開く) でライブラリ・おすすめ・ピア・好みマップ・設定を扱う。

## 定数 (src/core/constants.ts)

| 名前 | 値 | 意味 |
|---|---|---|
| `JUKEBOX_ROOM_ID` | `"tc-jukebox"` | 全ユーザー共通のルーム ID |
| `MIST_INVITE_SALT` / `MIST_INVITE_CODE` | `tik-choco-v1` / `tik-choco-public-v1` | tik-choco アプリ群共通の Nostr 名前空間 |
| `WORLD_SCALE` / `AOI_RANGE` | 100 / 45 | 好み座標 (-1..1) → mistlib 座標、AOI 半径 |

## 推薦アルゴリズム

1. **曲の特徴量** (`core/features.ts`): タグ (ジャンル・ムード) とアーティストを feature hashing で 64 次元ベクトルへ。
2. **3 次元の好み座標**: X=エネルギー、Y=ムード、Z=サウンド(アコースティック↔エレクトロニック)。
   既知ジャンルは `core/lexicon.ts` の辞書座標、未知タグは固定シードのランダム射影 (64→3) で補う。全ピアが同じ辞書と射影を使うので座標を比較できる。
3. **ユーザーの好み**: ライブラリの各曲を重み付け平均 (いいね +1、再生 +0.08/回、スキップ −0.15/回、嫌い −1)。
4. **mistlib の位置 = 好み座標 × WORLD_SCALE**。mistlib の AOI (Area of Interest) に入ったピアが「好みが近い近くのピア」になる。
5. **協調フィルタリング** (`core/recommender.ts`): ピア類似度 = 0.6·cos(64次元) + 0.4·いいね曲の重なり (近くのピアは ×1.15)。
   `cf(t) = Σ_評価者 sim·rating / (Σ_評価者 sim + 1)` (値域固定の縮小推定)、`score = 0.65·cf + 0.35·内容類似`、同アーティスト連続を減衰。
6. ピアがオフラインになっても、受け取った共有リストは 7 日間キャッシュして推薦に使う。

## P2P プロトコル (src/core/protocol.ts)

JSON 文字列を `DELIVERY_RELIABLE` で送る。受信は必ず `decodeWire()` で検査する。

| メッセージ | 送信 | 内容 |
|---|---|---|
| `hello` | ルーム参加時・ピア接続時 (宛先指定)・好み変化時・60 秒ごと (ブロードキャスト) | name, profile{vector, position}, rev (共有リスト版番号), count |
| `list-req` | hello の rev が手元のキャッシュと違うとき、その相手へ | — |
| `list` | list-req への返信 (宛先指定) | rev, tracks: {track, rating}[] (最大 150 曲) |

共有するのは `shared: true` の曲だけ。再生履歴・日時は送らない。アートワーク URL は YouTube / Spotify CDN のみ許可。

## 拡張機能内メッセージ (src/shared/messages.ts)

### overlay ⇄ background (Port 名 `"overlay"`)
- bg → overlay: `{ type: "state", state: PlayerView }` (接続直後と変化のたび)
- overlay → bg: `{ type: "cmd", cmd: "toggle" | "next" | "prev" | "like" | "seek", value?: number }`、`{ type: "open-dashboard" }`、`{ type: "add-current" }` (YouTube 視聴ページで表示中の動画をライブラリへ追加)

```ts
interface PlayerView {
  current?: { track: Track; liked: boolean; likedBy: number };
  playing: boolean;
  position: number;   // 秒
  duration: number;   // 秒
  queueIndex: number;
  queueLength: number;
  nearbyPeers: number;  // AOI 内かつ接続中
  onlinePeers: number;
  network: "offline" | "connecting" | "online" | "error";
  needsGesture: boolean; // 自動再生がブロックされ、ユーザー操作が必要
  overlayEnabled: boolean;
}
```

### youtube ⇄ background (Port 名 `"yt"`)
- yt → bg: `{ type: "yt-state", videoId, currentTime, duration, paused, ended, meta: { title, channel, keywords: string[], genre?: string } }` (1 秒ごと + play/pause/ended イベント時)
- yt → bg: `{ type: "yt-ended", videoId }`、`{ type: "yt-blocked" }` (play() が NotAllowedError)、`{ type: "yt-resolved", videoId }` (検索結果ページで 1 件目を選んだ)
- bg → yt: `{ type: "yt-cmd", cmd: "play" | "pause" | "seek", value?: number }`
- background は自分が開いた「再生タブ」(tabId を chrome.storage.session に保存) からの状態だけを再生状態として扱う。他の YouTube タブの状態は「この曲を追加」のメタデータ取得にのみ使う。

### background ⇄ offscreen (`chrome.runtime.sendMessage`、`target` で宛先を区別)
- bg → off: `{ target: "offscreen", type: "publish", nodeId, name, profile, rev, tracks }`
- off → bg: `{ target: "background", type: "net-status", status }`、`"peer-hello"` {id, name, profile, rev, count}、`"peer-list"` {id, rev, tracks}、`"peer-aoi"` {id, nearby}、`"peer-left"` {id}、`"offscreen-ready"`

### dashboard → background (`chrome.runtime.sendMessage`、`target: "background"`)
`library-add` / `library-update` / `library-remove` / `play` {source, index | trackId} / `settings-update` / `spotify-connect` / `spotify-disconnect` / `spotify-import` / `enrich` / `clear-data`。
dashboard は表示用に chrome.storage.local を直接読み、`chrome.storage.onChanged` で再描画する (書き込みは background だけ)。

## 再生 (background/player.ts)

- キューの種類: `mix` (既定。ライブラリのいいね曲 2 曲ごとにおすすめ 1 曲を挟む)、`library`、`recommendations`。
- 再生: 再生タブがなければ `chrome.tabs.create({ url: https://www.youtube.com/watch?v=ID, active: settings.openPlayerInForeground })`、あれば `chrome.tabs.update`。
- youtubeId が無い曲 (Spotify から取り込んだ曲) は `https://www.youtube.com/results?search_query=<artist> <title>&tcjb=resolve` を開き、youtube.ts が 1 件目の動画を選んで `yt-resolved` を返す → ライブラリの曲に youtubeId を保存して視聴ページへ。10 秒で解決しなければ次の曲へ。
- `yt-ended` で再生回数 +1 → 次の曲。再生位置 80% 未満で「次へ」ならスキップ +1。「前へ」は 5 秒以上再生済みなら頭出し。
- おすすめ曲を最後まで再生したら、ライブラリに追加 (plays=1, liked=false, shared=settings.shareByDefault)。
- 自動再生がブロックされたら `needsGesture=true` にし、再生タブを前面化する。

## Spotify (src/shared/spotify.ts)

設定画面で Spotify アプリの Client ID を入力した場合だけ有効 (未設定でも全機能が YouTube だけで動く)。
- 認可: Authorization Code + PKCE を `chrome.identity.launchWebAuthFlow` で実行。redirect URI は `chrome.identity.getRedirectURL("spotify")` (設定画面に表示して Spotify Dashboard に登録してもらう)。scope: `user-top-read`。
- `enrichTrack`: `/v1/search?type=track` で曲を特定 → spotifyId・アートワーク・長さ、`/v1/artists?ids=` のジャンルをタグに追加。
- `importTopTracks`: `/v1/me/top/tracks?limit=50` をいいね曲としてライブラリへ (youtubeId は再生時に解決)。
- audio-features API は新規アプリで使えないため使わない。

## データ (chrome.storage.local)

| キー | 型 |
|---|---|
| `library` | `LibraryEntry[]` |
| `peers` | `Record<string, PeerState>` (7 日で失効) |
| `recommendations` | `Recommendation[]` |
| `settings` | `{ displayName, shareByDefault, overlayEnabled, openPlayerInForeground, spotifyClientId }` |
| `player` | `{ queue: Track[], queueIndex, source }` |
| `overlayUi` | `{ x, y, minimized }` |
| `nodeId` | string (mistlib のノード ID、初回に crypto.randomUUID) |
| `spotifyAuth` | `{ accessToken, refreshToken, expiresAt }` |
