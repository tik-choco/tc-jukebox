# Chrome ウェブストア掲載情報

Developer Dashboard に入力する内容の下書きです。実装やプライバシーポリシー（[PRIVACY.md](../PRIVACY.md)）を変えたときは、ここも合わせて更新してください。

## 単一目的 (Single purpose)

好みの近い利用者と音楽ライブラリの情報を P2P で交換し、協調フィルタリングで新しい曲を見つけて、YouTube の公式プレーヤーで再生する。

> Discover new music by exchanging music-library information with people who have similar taste over peer-to-peer connections, and play it with the official YouTube player.

すべての機能（ミニプレーヤー、サイドパネル、ライブラリ、おすすめ、フレンド、ミックス、プレイリスト、自動取り込み、AI タグ付け、バックアップ）は、この「音楽の発見・推薦・再生」のためのものです。

## 説明文

### 短い説明 (132 文字以内)

好みの近い人と P2P で曲を共有し、協調フィルタリングで新しい音楽を発見。YouTube の公式プレーヤーで再生するミニプレーヤー。

### 詳しい説明

TC Jukebox は、中央サーバーを使わずに音楽の好みを交換して、新しい曲を見つける拡張機能です。

- 好みの近い利用者が匿名で共有した曲から、協調フィルタリングでおすすめを作ります。
- 共有するかどうかは、インストール後の「はじめに」で選びます（参加しない / 受け取るだけ / 匿名で共有）。選ぶまでは何も送りません。
- 再生は YouTube の公式プレーヤー（裏の YouTube タブ、またはサイドパネル）で行います。
- Spotify・YouTube Music・Apple Music・SoundCloud・Amazon Music で聴いた曲を、同意した場合だけライブラリに取り込めます。
- 招待リンクで承認したフレンドとだけ、プレイリストを見せ合えます。通信は暗号化されます。
- プレイリスト、フレンドミックス、任意の AI タグ付け、mistvault による暗号化バックアップに対応します。

データは端末内に保存され、運営者がデータを集めることはありません。詳しくはプライバシーポリシーをご覧ください。

## プライバシーポリシーの URL

https://github.com/tik-choco/tc-jukebox/blob/main/PRIVACY.md
（main に反映されるまでは https://github.com/tik-choco/tc-jukebox/blob/develop/PRIVACY.md）

## 権限の説明 (Permission justification)

### permissions

| 権限 | 理由 |
|---|---|
| `storage` | ライブラリ・評価・プレイリスト・設定・同意の記録を端末内に保存するため。 |
| `offscreen` | WebRTC による P2P 通信は service worker で使えないため、通信用の offscreen document を作るため。 |
| `identity` | 任意の Spotify 連携で、OAuth（PKCE）のログイン画面を開くため（`chrome.identity.launchWebAuthFlow`）。 |
| `alarms` | 曲の情報の補完や P2P の再接続などを一定間隔で再開し、スリープタイマーの期限に再生を一時停止するため。 |
| `sidePanel` | サイドパネルに YouTube の公式埋め込みプレーヤーを表示して再生するため。 |
| `declarativeNetRequestWithHostAccess` | 拡張機能が開くサイドパネルの YouTube 埋め込みにだけ Referer（本プロジェクトの URL）を付けるため。付けないと埋め込みがエラー 153 で再生できない。他のサイトの通信には触れない。 |
| `activeTab` | ツールバーのメニューを開いたとき、そのタブのサイト名を取得して「このサイトでミニプレーヤーを表示」を切り替えるため。 |
| `scripting` | 利用者が「すべてのサイトにミニプレーヤーを表示」を選んだときだけ、ミニプレーヤーを動的に登録・解除するため。 |

### host_permissions

| ホスト | 理由 |
|---|---|
| `https://www.youtube.com/*` | 再生用の YouTube タブの操作、ミニプレーヤーの表示、曲に対応する動画の検索。 |
| `https://www.youtube-nocookie.com/*` | サイドパネルの YouTube 埋め込みに Referer を付ける declarativeNetRequest のルールのため。 |
| `https://api.spotify.com/*` | 任意の Spotify 連携で上位曲を取得するため。 |
| `https://accounts.spotify.com/*` | 任意の Spotify 連携のトークン取得・更新のため。 |
| `https://itunes.apple.com/*` | 追加した曲の正式な曲名・アートワーク・長さ・ジャンルを補うため（iTunes Search API）。 |
| `https://musicbrainz.org/*` | 追加した曲のアーティストのタグを補うため。 |
| `https://open.spotify.com/*` | Spotify で再生中の曲の表示と取り込み（同意時のみ）、Spotify の曲・アルバム・プレイリスト URL の取り込み（公開埋め込みページ）。 |
| `https://music.youtube.com/*` | YouTube Music で再生中の曲の表示と取り込み（同意時のみ）。 |
| `https://music.apple.com/*` | Apple Music で再生中の曲の表示と取り込み（同意時のみ）。 |
| `https://soundcloud.com/*` | SoundCloud で再生中の曲の表示と取り込み（同意時のみ）。 |
| `https://music.amazon.co.jp/*` | Amazon Music で再生中の曲の表示と取り込み（同意時のみ）。 |
| `https://music.amazon.com/*` | Amazon Music で再生中の曲の表示と取り込み（同意時のみ）。 |
| `https://data.tik-choco.com/*` | P2P の接続相手を見つけるための Nostr リレーの一覧（relays.json）を取得するため。 |
| `http://localhost/*` | 利用者が指定したローカルの AI（mistl など OpenAI 互換 API）とローカルの Nostr リレーに接続するため。 |
| `http://127.0.0.1/*` | 同上（ループバックアドレスで指定した場合）。 |

### optional_host_permissions

| ホスト | 理由 |
|---|---|
| `<all_urls>` | 利用者が「すべてのサイトにミニプレーヤーを表示」を選んだときだけ要求する。オフにすると権限を返す。 |
| `https://*/*` | 利用者が HTTPS の AI API（OpenAI 互換）を指定したときだけ、その接続先への権限を要求する。 |

## リモートコード

使用しません。すべてのコードは拡張機能のパッケージに含まれます（WASM は同梱の mistlib を `wasm-unsafe-eval` で実行）。`just release-check` で、外部からのスクリプト読み込みや `eval` が無いことを確認します。

## データの使用 (Privacy practices)

Developer Dashboard の「プライバシーへの取り組み」に次のとおり入力します。

### 扱うデータの種類

| 種類 | 該当 | 内容 |
|---|---|---|
| 個人を特定できる情報 | 該当する | フレンドに表示する名前（利用者が任意に決める）。承認したフレンドにだけ送る。 |
| 健康に関する情報 | 該当しない | |
| 財務情報と支払い情報 | 該当しない | |
| 認証情報 | 該当する | 任意の AI の API キー、Spotify のトークン。端末内に保存し、それぞれのサービスにだけ送る。 |
| 個人的なコミュニケーション | 該当しない | |
| 位置情報 | 該当しない | （WebRTC の通信相手には IP アドレスが見えることをプライバシーポリシーに記載） |
| ウェブ履歴 | 該当しない | 閲覧したページの一覧や URL は扱わない。 |
| ユーザーのアクティビティ | 該当する | 同意した場合のみ、対象の音楽サイトで再生中の曲と再生状態を読み取り、ライブラリに追加する。再生回数やいいねは推薦に使う。 |
| ウェブサイトのコンテンツ | 該当する | 同意した場合のみ、対象の音楽サイトの Media Session から曲名・アーティスト・アルバム・アートワークの URL を読む。 |

### AI 曲の GLOBAL 公開と試聴

AI 曲の GLOBAL 公開は既定オフで、自作の 12 MiB 以下の曲ごとに確認して同意した場合に有効になります。GLOBAL が「匿名で共有」の間、曲名・音声形式・サイズ・長さと音声を匿名の不特定の相手に送信します。公開 ID はセッションごとのランダム値です。プロンプト・モデル名・作成日時・DID・表示名・ハッシュ・端末内の曲 ID は送信項目に含みません。

相手は録音・保存できるため公開停止後の回収はできません。同じ音声を持つ人や共有済みのフレンドが GLOBAL 上の参加を見分ける可能性があり、WebRTC の相手には IP アドレスが見えます。

受信曲の内容は確認されていません。音声は「試聴」を押したときだけ取得し、目録とともにセッション中のメモリだけで扱います。拡張機能内での保存・ライブラリ追加はできず、履歴・聴取記録・おすすめ・プレイリスト・再共有・保管庫同期の対象にも入りません。セッション終了・GLOBAL 停止・同意の変更・データの全削除で破棄します。

### 申告 (Certifications)

- 承認された用途以外で第三者にユーザーデータを販売・移転しない。
- 単一目的と関係のない用途でユーザーデータを使用・移転しない。
- 信用力の判断や貸付の目的でユーザーデータを使用・移転しない。

## スクリーンショットと画像

- アイコン: public/icons/icon128.png
- スクリーンショット（1280×800 または 640×400）: はじめに画面、ミニプレーヤー、サイドパネル、おすすめ、プレイリスト（公開前に用意する）
- 小さいプロモーションタイル（440×280）: 公開前に用意する

## 審査メモ

- 共有・自動取り込み・AI 送信は、すべて「はじめに」または設定で利用者が選ぶまで行わない。
- すべてのサイトへのアクセスは任意の権限で、利用者が選んだときだけ要求する。
- 中央サーバーは無い。P2P の相手は他の利用者のブラウザー。
