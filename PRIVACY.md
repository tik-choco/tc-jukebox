# TC Jukebox プライバシーポリシー

最終更新日: 2026年11月29日

TC Jukebox（以下「本拡張機能」）は、好みの近い利用者どうしで音楽の情報を P2P（端末どうしの直接通信）で交換し、新しい曲の発見と再生を助ける Chrome / Edge 用の拡張機能です。
本拡張機能の運営者（tik-choco）は**中央サーバーを持たず、利用者のデータを受け取ったり、保存したり、販売したりしません**。データは原則として利用者の端末の中に保存されます。

このポリシーでは、本拡張機能が扱う情報、その目的、送られる先、保存期間、利用者が選べることを説明します。

## 1. 基本方針

- **端末内に保存**: ライブラリ・評価・再生回数・プレイリスト・ミックス・設定は、ブラウザーの拡張機能用の保存領域（chrome.storage・IndexedDB・localStorage）に保存します。
- **同意してから送る**: インストール直後の「はじめに」で利用者が選ぶまで、GLOBAL ルームへの参加・自動取り込み・AI への送信は行いません。
- **必要な情報だけ**: 送る情報は、各機能に必要な範囲に限ります。
- **いつでも止められる**: 共有の停止、フレンドの解除、データの消去をいつでも行えます。

## 2. 扱う情報と目的

| 情報 | 目的 | 保存場所 |
|---|---|---|
| ライブラリの曲（曲名・アーティスト・タグ・YouTube / Spotify の ID・アートワークの URL・長さ） | 再生・推薦 | 端末内 |
| いいね・低評価・再生回数・スキップ回数・追加日時 | 好みの計算・推薦 | 端末内 |
| 好みのベクトルと 3 次元座標（タグから計算した数値） | 好みの近いピアの判定 | 端末内 |
| 自動取り込みで読み取る再生中の曲（曲名・アーティスト・アルバム・アートワークの URL・再生状態） | ライブラリへの追加（同意した場合のみ） | 端末内 |
| プレイリスト・ミックス | 再生・整理 | 端末内 |
| フレンド用の表示名・DID（公開鍵から作る識別子）とその秘密鍵、フレンドとの共有鍵、招待の秘密値 | フレンドの認証と暗号化通信 | 端末内（秘密鍵と共有鍵は外部へ送りません） |
| AI の接続先・タスク別モデル・送信同意・API キー（設定した場合） | AI によるタグ付け・作曲など | 拡張機能の端末内ストレージ（API キーは暗号化せずブラウザーのプロファイル内に保存します） |
| AI で作った音声と曲名・プロンプト・モデル・公開範囲 | 拡張機能での再生・利用者が有効にした保管庫への同期 | 端末内。保管庫を有効にすると暗号化して同期します |
| GLOBAL で受け取る AI 曲の曲名・形式・サイズ・長さ・一時的な公開 ID と音声 | 利用者が選んだ曲の試聴 | セッション中のメモリのみ。音声は試聴の操作時に取得します |
| 歌詞の利用同意と取得した歌詞 | 再生中の曲の歌詞を表示 | 端末内。歌詞のキャッシュは最大 200 曲、30 日間 |
| Spotify のアクセストークン（連携した場合） | Spotify の上位曲の取り込み | 端末内 |
| mistvault のコード（有効にした場合） | 暗号化バックアップと同期 | 端末内 |

本拡張機能は、**閲覧中の Web ページの URL・内容・閲覧履歴を収集しません**。自動取り込みは、対象の音楽サイトで Media Session API（ブラウザーが提供する再生中の曲の情報）から上の項目だけを読み取ります。

## 3. 情報が送られる先

### 3.1 GLOBAL ルーム（P2P、利用者の選択による）

「はじめに」または設定で選んだ参加方法に従います。

- **参加しない**: GLOBAL ルームには接続しません。
- **受け取るだけ**: GLOBAL ルームに接続して共有リストを要求し、利用者が AI 曲の「試聴」を押した場合はその音声の断片を要求します。
- **匿名で共有**: 次の情報を GLOBAL ルームの他の利用者に送ります。
  - 送るもの: 「匿名で共有」にした曲の曲名・アーティスト・タグ・YouTube / Spotify の ID・アートワークの URL・評価、好みのベクトルと座標、共有リストの版番号と曲数。
  - 送らないもの: 表示名・DID・再生履歴・再生日時・取り込み元・閲覧中のページ。

共有リストは、YouTube / Spotify の ID があり、低評価や評価値 0 に該当しない通常の曲から最大 150 曲を選びます。受信側が曲一覧から計算する好みがライブラリ全体の好みに近くなるように選びます。好みのベクトルと座標は AI 曲を除くライブラリから計算し、曲ごとの共有設定は一覧への掲載に適用します。

AI 曲の「GLOBAL に公開 (匿名)」は曲ごとの確認と同意で有効になります。既定はオフで、自作の 12 MiB 以下の曲が対象です。GLOBAL が「匿名で共有」の間、曲名・音声形式・サイズ・長さと音声を相手に送り、通信のためにセッションごとのランダムな公開 ID を使います。プロンプト・モデル名・作成日時・DID・表示名・音声のハッシュ・端末内の AI 曲 ID は送信項目に含みません。

受け取った AI 曲は試聴専用です。内容は確認されていません。拡張機能内での保存やライブラリ追加はできず、履歴・聴取記録・おすすめ・プレイリスト・保管庫同期にも入りません。目録と試聴用音声はメモリだけに保持し、セッション終了、GLOBAL 停止、同意の変更、データの全削除で破棄します。曲を隠す操作はこの端末のセッション中に反映します。

公開をやめると配信を停止しますが、相手は音声を録音・保存できるため回収はできません。同じ音声を取得した人や、この曲を共有したフレンドは、あなたの GLOBAL 上の参加を見分けられる可能性があります。

注意事項:

- 匿名であっても、音楽の好みから個人の特徴が推測される場合があります。
- P2P 通信には WebRTC を使うため、通信相手には利用者の IP アドレスが見えます。本拡張機能は IP アドレスを隠す匿名ネットワークではありません。
- GLOBAL ルームとフレンドとの通信は同じ通信 ID を使うため、承認したフレンドは自分の匿名プロフィールがどれかを照合できます。通信 ID は拡張機能が起動するたびに変わります。
- 接続相手を見つけるため、Nostr のリレーサーバー（tik-choco が公開している一覧 data.tik-choco.com に載っているリレー）に接続の案内を送ります。

### 3.2 フレンド（P2P、承認した相手だけ）

招待リンクで申請し、相手が承認した場合にだけ、次の情報を AES-GCM で暗号化して送ります。

- 表示名、DID と本人確認用の署名
- ライブラリの曲（低評価の曲、「フレンドにも見せない」にした曲、AI 曲を除く。最大 500 曲）といいね・再生回数

自作した AI 曲で「フレンドに共有」を選んだ場合、その曲の名前と暗号化した音声を認証済みのフレンドが取得できます。暗号鍵はフレンド間の暗号化通信で送ります。作曲用プロンプトはフレンドに送りません。共有を解除した後も、相手が受信済みのデータを消せる保証はありません。

フレンドの解除は、いつでもダッシュボードから行えます。

### 3.3 曲の情報を補う外部サービス

手動で追加した曲と、同意後に自動取り込みで追加した曲について、曲名とアーティスト名を次のサービスに送り、正式な曲名・アートワーク・長さ・ジャンル・タグを補います。それより前からライブラリにある曲は、利用者が「情報を補完」を押したときだけ送ります。

- Apple の iTunes Search API（itunes.apple.com）
- MusicBrainz（musicbrainz.org）
- YouTube の検索（www.youtube.com。再生用の動画を探すため）
- Spotify の公開埋め込みページ（open.spotify.com。Spotify の曲・アルバム・プレイリストの URL を追加したとき）

### 3.4 再生

- **裏の YouTube タブ**（既定）: YouTube の公式サイトを開いて再生します。YouTube（Google）には通常の視聴と同じ情報が伝わります。閲覧中のサイトは YouTube に伝えません。
- **サイドパネル**: YouTube の公式埋め込みプレーヤー（www.youtube-nocookie.com）で再生します。埋め込みに必要な Referer として本プロジェクトの URL（https://github.com/tik-choco/tc-jukebox）を送ります。閲覧中のサイトは YouTube に伝えません。

ビジュアライザーを表示している間だけ、拡張機能が再生する音声を端末内で解析します。解析に使う音声と解析結果は録音・保存せず、端末の外へ送信しません。ビジュアライザーの表示設定はこの端末に保存します。

### 3.5 AI（利用者が設定した場合のみ）

AI の接続を有効にする前に、タスクの送り先・モデル・送る内容を表示して確認します。接続先・モデル・使用する API キーを変えたときは、もう一度確認します。HTTPS の API にはブラウザーで許可した接続先だけにアクセスします。モデル一覧の取得やローカルの mistl の検出は確認操作から行います。

- 送り先: 利用者が指定した AI Network のルーム（ルームで AI を提供している他の利用者）、またはローカルの mistl・OpenAI 互換 API。
- 送る内容: 曲名・アーティスト名・既存のタグ、曲名の解析に使う動画のタイトルとチャンネル名、フレンドミックスではメンバーの表示名と上位のタグ、AI 作曲では送信前に表示するプロンプトとモデル。
- 設定した API キーは、指定した HTTP API の認証にのみ使います。AI Network のルームへの送信には API キーを含めません。
- 送り先での情報の扱いは、それぞれの提供者の方針に従います。

### 3.6 Spotify アカウント連携（任意）

利用者が「Spotify でログイン」を選んだ場合だけ、OAuth（PKCE）で Spotify にログインし、上位曲（user-top-read）を取り込みます。アクセストークンは端末内に保存し、ログアウトで削除します。

### 3.7 mistvault による暗号化バックアップと同期（任意、既定はオフ）

有効にした場合だけ、ライブラリ・プレイリスト・ミックス・表示の設定の一部・AI 曲の情報と音声を**端末内で暗号化してから**、利用者が登録した mistl の分散保管庫に保存し、自分の別の端末と同期します。
DID の秘密鍵・フレンドの鍵・AI の接続設定、タスク設定、送信同意、API キー・Spotify のトークン・キャッシュは含めません。保管庫のコードを知っている人は保管庫を読み書きできるため、コードは安全に保管してください。

### 3.8 歌詞（LRCLIB、任意、既定はオフ）

歌詞を表示するため、設定または「再生中」で説明を確認して同意し、さらにブラウザーで許可したときだけ、再生中の曲の曲名・アーティスト名・アルバム名・長さを LRCLIB（lrclib.net）に送ります。クライアント識別のため、`Lrclib-Client` ヘッダーで拡張機能名・バージョン・プロジェクトの URL も送ります。ライブラリ・好み・再生履歴・名前・DID・リファラー・Cookie は送りません。AI 曲、フレンドの AI 曲、GLOBAL の試聴は取得対象外です。

ダッシュボードの「設定」→「歌詞」をオフにするか、ブラウザーで LRCLIB への権限を取り消すと送信を停止します。同意の記録と歌詞キャッシュはこの端末に保存し、mistvault では同期しません。「データの消去」で両方を削除します。

### 3.9 ネットワーク診断ログ（開発者モード、任意）

開発者向けの情報を表示し、この端末でネットワークログをオンにした場合だけ、接続状態と通信の診断情報を端末内のメモリに記録します。ログの記録設定は端末ごとに保存し、同期しません。ログにはトークン、API キー、曲名、DID、ルーム ID、IP アドレス、プロンプトなどのリクエスト本文を含めません。ログは外部へ自動送信されず、利用者が設定画面からコピー・保存・消去できます。開発者向け表示または記録をオフにするとログを消去します。

## 4. 保存期間

- 端末内のデータは、利用者が削除するか拡張機能を削除するまで保存します。
- GLOBAL で他の利用者から受け取った共有リストは最大 50 人分保存します。最後の確認が古いものから整理し、最後に確認してから 7 日で削除します。
- 曲の情報の補完結果のキャッシュは 30 日で削除します。
- 歌詞のキャッシュは最大 200 曲で、取得から 30 日で期限切れになります。
- ブラウザーの保存容量を超えた場合は、ライブラリなどの保存を優先し、歌詞キャッシュ、GLOBAL で受け取った共有リストと関連する推薦・オンライン状態の順に整理します。
- 同期のための削除の記録は 90 日で整理します。

## 5. 利用者が選べること

- GLOBAL ルームへの参加方法（参加しない / 受け取るだけ / 匿名で共有）と、曲ごとの共有の有無
- 自動取り込みのオン / オフ
- すべてのサイトにミニプレーヤーを表示するかどうか（表示する場合だけ、すべてのサイトへのアクセス権限を求めます）
- フレンドの追加と解除、招待リンクの無効化
- AI の接続の有無と接続先、API キーの表示と削除
- Spotify 連携と mistvault の有効 / 無効
- LRCLIB の歌詞表示の有効 / 無効
- **データの消去**: ダッシュボードの設定から、端末内に保存したすべてのデータ（DID の鍵・フレンドの鍵・プレイリストなどを含む）を消去できます。消去すると通信を止め、「はじめに」から始め直します。mistvault の保管庫にあるバックアップは、保管庫の側に残ります。

## 6. 第三者への提供

本拡張機能の運営者は、利用者のデータを販売せず、広告に使わず、第三者に提供しません。上の「3. 情報が送られる先」は、利用者が選んだ機能を動かすために、端末から直接送られるものです。

## 7. 子どもの利用

本拡張機能は子どもを対象としたサービスではありません。

## 8. 変更

このポリシーを変更する場合は、このファイルを更新します。送る情報や送り先が変わる場合は、拡張機能の「はじめに」で改めて確認します。

## 9. お問い合わせ

GitHub の Issues（https://github.com/tik-choco/tc-jukebox/issues）でお問い合わせください。

---

## English summary

TC Jukebox does not operate a central server and never receives, sells, or shares your data. Your library, ratings, play counts, playlists, and settings stay in your browser.
Nothing is sent to the GLOBAL peer-to-peer room, no now-playing information is read, and nothing is sent to AI providers until you choose in the onboarding screen.
If you choose "share anonymously", other peers receive song metadata and ratings for up to 150 eligible songs and a taste vector, without your name or DID. The list is selected to represent your library's overall taste. Peers can see your IP address because WebRTC is used.
GLOBAL publication of an AI song additionally requires consent for that song and defaults to off. Eligible self-created songs send their title, format, size, duration, audio, and a random session ID. People receiving the same audio, including friends, may recognize you. Recipients can record or save audio outside the extension, so publication cannot be recalled. Received GLOBAL AI songs are preview-only within the extension and remain in session memory without entering the library, history, listening records, recommendations, playlists, or vault sync.
Approved friends receive your display name, DID, and library (excluding disliked or hidden songs), encrypted with AES-GCM.
Song titles and artist names are sent to the iTunes Search API, MusicBrainz, and YouTube search to complete metadata. AI, Spotify, and mistvault backup are optional and off until you enable them.
Lyrics from LRCLIB (lrclib.net) are off by default. With your consent and browser permission, TC Jukebox sends the current track's title, artist, album, and duration to display lyrics. The `Lrclib-Client` header contains the extension name, version, and project URL to identify the client. Requests omit the referrer and cookies. AI songs and GLOBAL previews are excluded. The local lyrics cache holds up to 200 tracks for 30 days and is excluded from vault sync. You can turn lyrics off in Settings or revoke the site permission. Erasing local data removes the lyrics consent and cache.
Optional network diagnostics are recorded in local device memory only when developer mode and the per-device recording switch are both on. The logs are cleared when either setting is turned off and are never sent automatically. You can copy, save, or clear them in Settings.
You can stop sharing, remove friends, and erase all local data at any time from the dashboard. Contact: https://github.com/tik-choco/tc-jukebox/issues
