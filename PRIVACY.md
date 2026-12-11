# TC Jukebox プライバシーポリシー

最終更新日: 2026年12月11日（日本時間）

TC Jukebox（以下「本拡張機能」）は、好みの近い利用者どうしで音楽の情報を P2P（端末どうしの直接通信）で交換し、新しい曲の発見と再生を助ける Chrome / Edge 用の拡張機能です。
ライブラリや設定は端末内に保存します。運営者はライブラリを集約せず、利用者のデータを広告に使ったり販売したりしません。機能に応じて、下記の通信相手やサービスへ端末からデータを送ります。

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
| 聴取の記録（日ごとに聴いた曲と回数、曲名・アーティスト・タグの控え） | 「まとめ」での月・年ごとの集計 | 端末内のみ。送信せず、バックアップにも含めません |
| 好みのベクトルと 3 次元座標（タグから計算した数値） | 好みの近いピアの判定 | 端末内 |
| 自動取り込みで読み取る再生中の曲（曲名・アーティスト・アルバム・アートワークの URL・再生状態） | ライブラリへの追加（同意した場合のみ） | 端末内 |
| プレイリスト・ミックス | 再生・整理 | 端末内 |
| フレンド用の表示名・DID（公開鍵から作る識別子）とその秘密鍵、フレンドとの共有鍵、招待の秘密値 | フレンドの認証と暗号化通信 | 端末内（秘密鍵と共有鍵は外部へ送りません） |
| AI の接続先・タスク別モデル・送信同意・API キー（設定した場合） | AI によるタグ付け・作曲など | 拡張機能の端末内ストレージ（API キーは暗号化せずブラウザーのプロファイル内に保存します） |
| AI で作った音声と曲名・プロンプト・モデル・公開範囲 | 拡張機能での再生・利用者が有効にした保管庫への同期 | 端末内。保管庫を有効にすると暗号化して同期します |
| GLOBAL で受け取る AI 曲の曲名・形式・サイズ・長さ・一時的な公開 ID と音声 | 利用者が選んだ曲の試聴 | セッション中のメモリのみ。音声は試聴の操作時に取得します |
| 歌詞の利用同意と取得した歌詞 | 再生中の曲の歌詞を表示 | 端末内。歌詞のキャッシュは最大 200 曲、30 日間 |
| Spotify のアクセス・更新トークン（連携した場合） | Spotify の URL と上位曲の取り込み | 端末内 |
| mistvault のコード（有効にした場合） | 暗号化バックアップと同期 | 端末内 |

閲覧履歴の一覧、一般のページ本文、入力したパスワード、端末の位置情報を収集しません。ミニプレーヤーは対応する音楽サイトで動作します。再生や表示に必要な範囲でサイト名や曲・動画の URL を端末内で参照します。明示的に追加した URL は曲の識別と情報取得に使います。自動取り込みを有効にすると、Media Session の曲情報と再生状態を読み取ります。

## 3. 情報が送られる先

### 3.1 GLOBAL ルーム（P2P、利用者の選択による）

「はじめに」または設定で選んだ参加方法に従います。

- **参加しない**: GLOBAL ルームには接続しません。
- **受け取るだけ**: GLOBAL ルームに接続して共有リストを要求し、利用者が AI 曲の「試聴」を押した場合はその音声の断片を要求します。
- **匿名で共有**: 次の情報を GLOBAL ルームの他の利用者に送ります。
  - 送るもの: 「匿名で共有」にした曲の曲名・アーティスト・利用者が追加したと確認できるタグ・YouTube ID・アートワークの URL・評価、好みのベクトルと座標、共有リストの版番号と曲数。
  - 送らないもの: 表示名・DID・再生履歴・再生日時・取り込み元・閲覧中のページ・Spotify ID。

共有リストは、YouTube ID があり、低評価や評価値 0 に該当しない通常の曲から最大 150 曲を選びます。Spotify 由来の曲 (`sp:` の曲 ID、Spotify ID、`sp:` の別名キー、取り込み元「Spotify」のいずれかを持つ曲) は、AI のタグ付け・AI での名前の照会・AI 曲の好みの入力、GLOBAL への公開、フレンドへのライブラリの共有の対象になりません。あとからその曲の YouTube のリンクを追加しても変わりません。統合した曲に Spotify の曲名・アーティストとタグが残るためです。一緒に聴くでも、Spotify 由来の曲の再生中は何も共有しません。受信側が曲一覧から計算する好みがライブラリ全体の好みに近くなるように選びます。好みのベクトルと座標は AI 曲を除くライブラリから計算し、タグは利用者が追加したと確認できるものだけを使います。曲ごとの共有設定は一覧への掲載に適用します。新しく加わる曲の共有の既定値は自分で追加した曲にだけ使い、フレンドのライブラリや GLOBAL のおすすめ、一緒に聴くで受け取った曲が再生の完走やいいねで加わる場合と、ダッシュボードのおすすめ・フレンドのカードから追加する場合は、共有しない状態で追加します。

AI 曲の「GLOBAL に公開 (匿名)」は曲ごとの確認と同意で有効になります。既定はオフで、自作の 12 MiB 以下の曲が対象です。GLOBAL が「匿名で共有」の間、曲名・音声形式・サイズ・長さと音声を相手に送り、通信のためにセッションごとのランダムな公開 ID を使います。プロンプト・モデル名・作成日時・DID・表示名・音声のハッシュ・端末内の AI 曲 ID は送信項目に含みません。

受け取った AI 曲は試聴専用です。内容は確認されていません。拡張機能内での保存やライブラリ追加はできず、履歴・聴取記録・おすすめ・プレイリスト・保管庫同期にも入りません。目録と試聴用音声はメモリだけに保持し、セッション終了、GLOBAL 停止、同意の変更、データの全削除で破棄します。曲を隠す操作はこの端末のセッション中に反映します。

公開をやめると配信を停止しますが、相手は音声を録音・保存できるため回収はできません。同じ音声を取得した人や、この曲を共有したフレンドは、あなたの GLOBAL 上の参加を見分けられる可能性があります。

注意事項:

- 匿名であっても、音楽の好みから個人の特徴が推測される場合があります。
- P2P 通信には WebRTC を使うため、通信相手には利用者の IP アドレスが見えます。本拡張機能は IP アドレスを隠す匿名ネットワークではありません。
- GLOBAL ルームとフレンドとの通信は同じ通信 ID を使うため、承認したフレンドは自分の匿名プロフィールがどれかを照合できます。通信 ID は拡張機能が起動するたびに変わります。
- 接続相手を見つけるため、公開されているリレー一覧（data.tik-choco.com）を取得し、Nostr のリレーサーバーに接続の案内を送ります。一覧が取得できないときは、内蔵のリレー候補（nostr.fediverse.jp、relay-jp.nostr.wirednet.jp、relay.primal.net）を使います。接続先には接続元の IP アドレスが伝わります。

### 3.2 フレンド（P2P、承認した相手だけ）

招待リンクで申請し、相手が承認した場合にだけ、次の情報を AES-GCM で暗号化して送ります。

- 表示名、DID と本人確認用の署名
- ライブラリの曲（低評価の曲、「フレンドにも見せない」にした曲、AI 曲を除く。最大 500 曲）といいね・再生回数

自作した AI 曲で「フレンドに共有」を選んだ場合、その曲の名前と暗号化した音声を認証済みのフレンドが取得できます。暗号鍵はフレンド間の暗号化通信で送ります。作曲用プロンプトはフレンドに送りません。共有を解除した後も、相手が受信済みのデータを消せる保証はありません。

フレンドの解除は、いつでもダッシュボードから行えます。

#### 一緒に聴く（P2P、利用者が部屋を作るか参加した場合だけ）

部屋にいる間は、参加者の DID と本人確認用の署名、接続 ID を部屋の参加者とやり取りします。ホストは再生中の曲のメタデータ（曲 ID、曲名、アーティスト名、タグ、アートワークの URL、長さ）、再生・一時停止と再生位置を送ります。ホストが参加者の操作を許可した場合、参加者が選んだ曲のメタデータと再生操作をホストに送り、ホストが適用した結果を参加者に送ります。ホストが退出するか接続が切れると、残った参加者の 1 人がホストを引き継ぎ、それ以降はその人の再生状態を送ります。引き継ぎの確認のため、以前のホストの DID と署名も参加者に送ります。フレンドを招待すると、部屋に入るための情報をフレンド間の暗号化通信で送ります。受け取った側は約 10 分間メモリにだけ保持します。端末内の音声ファイルは送りません。招待リンクを知っている人は参加でき、参加者はこれらの情報を受け取れます。通信は WebRTC の暗号化を使います。ダッシュボードの「退出」でいつでも止められます。

### 3.3 曲の情報を補う外部サービス

手動で追加した曲と、同意後に自動取り込みで追加した曲について、曲名とアーティスト名を次のサービスに送り、正式な曲名・長さ・ジャンル・タグを補います。それより前からライブラリにある曲は、利用者が「情報を補完」を押したときだけ送ります。

- Apple の iTunes Search API（itunes.apple.com）で、曲名・アーティスト名・アルバム名・長さ・ジャンルを補います。
- MusicBrainz（musicbrainz.org）から取得するアーティストのタグには [CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/) が適用されます。取得したタグは端末上のおすすめに使われ、承認したフレンドへの曲の共有に含まれる場合があります。
- 利用者がライブラリの曲の「クレジット」を開いたときと「情報を補完」を押したときは、作詞・作曲・編曲・プロデュースのクレジットを調べるため、曲名とアーティスト名を MusicBrainz に送ります。曲の長さは送らず、候補を選ぶのに端末内で使うだけです。まとめて自動で取得することはありません。結果は補完結果と同じキャッシュ（最大 500 件・30 日）に保存し、MusicBrainz の識別子は保存しません。
- YouTube oEmbed（www.youtube.com。追加した動画の URL からタイトルとチャンネル情報を取得するため）

### 3.4 再生

- **裏の YouTube タブ**（既定）: YouTube の公式サイトを開いて再生します。YouTube（Google）には通常の視聴と同じ情報が伝わります。閲覧中のサイトは YouTube に伝えません。
- **サイドパネル**: YouTube の公式埋め込みプレーヤー（www.youtube-nocookie.com）で再生します。埋め込みに必要な Referer として本プロジェクトの URL（https://github.com/tik-choco/tc-jukebox）を送ります。閲覧中のサイトは YouTube に伝えません。

ビジュアライザーを表示している間だけ、拡張機能が再生する端末内の音源と作った曲の音声を端末内で解析します。YouTube の音声は取得・解析しません。解析に使う音声と解析結果は録音・保存せず、端末の外へ送信しません。ビジュアライザーの表示設定と、音に合わせて遊ぶ「ビートロック」の最高得点はこの端末に保存します。

対応サイトで再生中の曲と再生状態は、表示と操作のために拡張機能内で再生元タブからミニプレーヤーやポップアップへ中継します。ライブラリへの自動追加には同意が必要です。広告を検出した場合は自動取り込みの報告を止めます。アートワークの表示時は画像の配信元から読み込むため、配信元に IP アドレスと画像のリクエストが伝わります。

### 3.5 AI（利用者が設定した場合のみ）

AI の接続を有効にする前に、タスクの送り先・モデル・送る内容を表示して確認します。接続先・モデル・使用する API キーを変えたときは、もう一度確認します。HTTPS の API にはブラウザーで許可した接続先だけにアクセスします。モデル一覧の取得やローカルの mistl の検出は確認操作から行います。

- 送り先: 利用者が指定した AI Network のルーム（ルームで AI を提供している他の利用者）、または利用者が指定したローカルの mistl、もしくは OpenAI 互換 API（ローカルまたは HTTPS）。
- 送る内容: 曲名・アーティスト名・既存のタグ、曲名の解析に使う動画のタイトルとチャンネル名、フレンドミックスではメンバーの表示名と上位のタグ、AI 作曲では送信前に表示するプロンプトとモデル、文章からのプレイリスト作成では入力した文章とライブラリの候補曲 (最大 300 曲) の曲名・アーティスト・タグ、歌詞の訳と読みでは表示中の歌詞の本文 (行ごと)。
- 文章からのプレイリスト作成と AI 作曲は、毎回送る前に送り先・モデル・送る内容を確認画面に出し、利用者が送信を押したときだけ送ります。プレイリスト作成では再生回数・いいね・再生日時・DID・表示名・URL・動画 ID を送りません。入力した文章は保存しません。
- 歌詞の訳と読みは既定でオフです。設定でオンにしたうえで、曲ごとに利用者が「訳と読み」を押し、送り先・モデル・行数・文字数の確認画面で送信を選んだときだけ、表示中の歌詞の行を送ります。曲名・アーティスト名・再生位置は送りません。結果は端末に最大 100 曲・30 日キャッシュし、原文とモデル名は保存しません。訳は共有・バックアップ (mistvault)・フレンドへの送信に含めません。「データの消去」と AI の同意の取り消しでキャッシュを削除します。
- 設定した API キーは、指定した HTTP API の認証にのみ使います。AI Network のルームへの送信には API キーを含めません。
- 送り先での情報の扱いは、それぞれの提供者の方針に従います。
- この拡張機能は、AI のモデルを他の利用者に提供しません。ルームから AI の処理の依頼を受け付けることもありません。

### 3.6 Spotify アカウント連携（任意）

Spotify の曲・アルバム・プレイリストの URL を取り込むには、「Spotify でログイン」から OAuth（PKCE）で連携します。追加した URL の ID をアクセストークンとともに Spotify Web API に送り、曲情報を取得します。上位曲の取り込みにも同じ API を使います（user-top-read）。アクセス・更新トークンは端末内に保存し、Spotify のアカウント・API サービスに認証と更新のために送ります。ログアウトで端末から削除します。Chrome ウェブストア版を含め、Spotify 連携なしで配布するビルドは、Spotify に接続せず、Spotify のページも読み取りません。

### 3.7 mistvault による暗号化バックアップと同期（任意、既定はオフ）

有効にした場合だけ、ライブラリ・プレイリスト・ミックス・保存したラジオ局（名前と起点: 種類と曲の情報またはアーティスト名）・表示の設定の一部・AI 曲の情報と音声を**端末内で暗号化してから**、利用者が登録した mistl の分散保管庫に保存し、自分の別の端末と同期します。ラジオで流した曲の履歴・キュー・再生位置は含めません。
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
- 歌詞の訳と読みのキャッシュは最大 100 曲・2MB で、30 日で期限切れになります。
- 聴取の記録は今年と前年の分だけ残し、年が変わると前々年の分を削除します。保存容量が 8MB を超えている間は記録しません。
- ブラウザーの保存容量を超えた場合は、ライブラリなどの保存を優先し、歌詞キャッシュ、GLOBAL で受け取った共有リストと関連する推薦・オンライン状態の順に整理します。
- 同期のための削除の記録は 90 日で整理します。

## 5. 利用者が選べること

- GLOBAL ルームへの参加方法（参加しない / 受け取るだけ / 匿名で共有）と、曲ごとの共有の有無
- 自動取り込みのオン / オフ
- 対応する音楽サイトでミニプレーヤーを表示するかどうか
- フレンドの追加と解除、招待リンクの無効化
- AI の接続の有無と接続先、API キーの表示と削除
- Spotify 連携と mistvault の有効 / 無効
- LRCLIB の歌詞表示の有効 / 無効
- 聴取の記録のオン / オフ（既定はオン）と、「まとめ」からの記録の消去
- **データの消去**: ダッシュボードの設定から、端末内に保存したすべてのデータ（DID の鍵・フレンドの鍵・プレイリストなどを含む）を消去できます。消去すると通信を止め、「はじめに」から始め直します。mistvault の保管庫にあるバックアップは、保管庫の側に残ります。

## 6. 第三者への提供

利用者のデータの販売、広告利用、信用力の判断は行いません。上の「3. 情報が送られる先」は、利用者が選んだ機能を動かすために、端末から直接送られるものです。

## 7. 子どもの利用

本拡張機能は子どもを対象としたサービスではありません。

## 8. 変更

このポリシーを変更する場合は、このページを更新します。送る情報や送り先が変わる場合は、拡張機能の「はじめに」で改めて確認します。

## 9. お問い合わせ

GitHub の Issues（https://github.com/tik-choco/tc-jukebox/issues）でお問い合わせください。

---

## Privacy policy (English)

Updated December 11, 2026.

TC Jukebox helps you discover, organize, and play music. Your browser stores your library, song metadata, ratings, plays and skips, playlists, mixes, preferences, and consent choices. Enabled integrations may also store friend identity and encryption keys, provider credentials, generated audio and prompts, and your vault code. Configured API keys are stored unencrypted in the browser profile. The extension does not collect general browsing history, general page text, typed passwords, or device location. It uses a supported music site's name or track URL locally for playback and display, and uses music URLs you explicitly add to identify and look up tracks. It does not sell user data or use it for advertising or credit decisions.

- **Local playback controls.** Current track details and playback state pass between the source tab, mini player and popup. Auto-import requires consent and pauses reporting when an ad is detected. Loading artwork exposes the image request and IP address to the image host. Audio analysis and the Beat Lock high score stay on the device.
- **Play and import.** The official YouTube player receives normal playback requests. The sidebar sends the project URL as the embed referrer. With auto-import enabled, the extension reads current song metadata and playback state on supported music sites. Added tracks can send titles and artists to iTunes and MusicBrainz for metadata. When you open **Credits** on a library track or press **Fill in track info**, the title and artist are sent to MusicBrainz to look up songwriting, arrangement, and production credits; the track length is not sent, and credits are never fetched in bulk. YouTube oEmbed receives the added video URL to look up its title and channel. Importing Spotify track, album, or playlist URLs requires signing in with Spotify via OAuth. The Spotify Web API receives the ID from the URL and an access token. The extension also uses the API to import top tracks. Access and refresh tokens are used with Spotify’s services and cleared from the device on sign-out. Builds distributed without the Spotify connection, including the Chrome Web Store version, do not contact Spotify or read Spotify pages.
- **Data sources.** MusicBrainz artist tags are licensed under [CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/). They help personalize recommendations on your device and may be included when sharing tracks with approved friends. GLOBAL song lists and the shared taste profile use only tags known to have been added by you.
- **Recommendations and friends.** GLOBAL is disconnected until you choose a mode. Receive-only mode requests lists and fetches audio only when you select a preview. Anonymous sharing sends eligible track metadata and ratings, a taste vector and coordinates, and list revision and size. Spotify-derived tracks (those with an `sp:` track ID, a Spotify ID, an `sp:` alias key, or the source "Spotify") are never sent to AI tagging, AI name lookup, or the AI-song preference prompt, never published to GLOBAL, and never included in friend library sharing; adding a YouTube link for the track later does not change this, because the merged track keeps the Spotify title, artist, and tags. Listen together shares nothing while such a track is playing. Spotify IDs, display names, durable friend identifiers, and play timestamps are excluded from GLOBAL lists. Approved friends can receive your display name, public identifier, and the permitted part of your music library, including likes and play counts, over encrypted connections. Relays help peers connect, and peers can see your IP address. Friends may be able to link your public sharing to your friend identity.
- **Listen together.** Only while you host or join a room, participants exchange public identifiers, signatures and connection IDs over WebRTC. The host also sends the current track metadata, play or pause state and playback position. If the host lets participants control playback, their playback actions and the metadata of tracks they choose are sent to the host, who shares the result with the room. If the host leaves or disconnects, a remaining participant becomes the host and shares their playback state instead. Public identifiers and signatures of earlier hosts are sent to participants to verify this. Inviting a friend sends the room access code over the encrypted friend connection, and the recipient keeps it only in memory for about 10 minutes. Local audio files are never sent. Anyone with the invite link can join and receive this. You can leave at any time.
- **Optional creation and sharing.** If you configure a provider and consent, the selected service or peer room receives data needed for the music task, such as titles, artists, tags, member display names and tags for friend mixes, your composition prompt, or the lines of the displayed lyrics when you ask for their translation and reading (off by default, sent only when you press the button for a track and confirm; the title, artist and playback position are not sent, results are cached on this device for up to 100 tracks and 30 days and are never shared or backed up), or the text you write to create a playlist together with the titles, artists and tags of up to 300 library tracks (shown for confirmation every time before sending; play counts, likes, timestamps and identifiers are not sent, and the text is not saved). A configured API key is used only with its API. The extension does not provide AI models to other users and does not accept AI requests from rooms. Sharing generated songs with friends sends the title and encrypted audio. Publishing an eligible self-created song in GLOBAL requires separate per-song consent and sends the title, format, size, duration, audio and a random session identifier. Preview catalogs and audio received from GLOBAL are kept in session memory. Ending sharing cannot erase copies already made by recipients.
- **Optional lyrics and backup.** If you enable lyrics and grant site permission, LRCLIB receives the current track title, artist, album, duration, and a header identifying the extension, version and project. Requests omit cookies and referrers. The local lyrics cache holds up to 200 tracks for 30 days. An enabled vault encrypts library data, saved radio stations (name and starting point: its kind and the track details or artist name), selected preferences and generated songs before syncing to the vault you configure. Radio history, the queue and playback position are not included. Friend keys, provider credentials, consent records for provider requests and caches are excluded.
- **Local processing and controls.** Recap keeps a per-day record of the songs you finish and how often, for the current and previous calendar year, only on your device; it is never sent or included in vault backups, and you can turn it off or clear it. The visualizer analyzes audio from on-device files and tracks you create locally while active, without recording or sending it. YouTube audio is never captured or analyzed. Optional network diagnostics stay in device memory unless you copy or save them. You can disable automatic import, disconnect integrations, stop sharing, remove friends and erase local data in Settings. Local data remains until erased or the extension is removed, subject to cache expiry. Clearing local data leaves separately stored vault backups in the vault. [Contact](https://github.com/tik-choco/tc-jukebox/issues)

## 隐私政策（简体中文）

更新日期为 2026 年 12 月 11 日。

TC Jukebox 用于发现、整理和播放音乐。浏览器在本机保存曲库、曲目信息、评分、播放和跳过次数、播放列表、混音、偏好和同意记录。启用相应功能后，本机也可能保存好友身份和密钥、服务凭据、生成的音频和提示词，以及保管库代码。配置的 API 密钥以未加密形式保存在浏览器配置文件中。扩展不收集一般浏览历史、普通网页正文、输入的密码或设备位置。播放和显示功能会在本机识别受支持的音乐网站或曲目 URL。你主动添加的音乐 URL 用于识别曲目和查询曲目信息。用户数据不会被出售或用于广告或信用评估。

- **本机播放控制。** 当前曲目信息和播放状态在来源标签页、迷你播放器与弹出窗口之间传递。自动导入需要同意，并在检测到广告时暂停报告。加载封面时，图片服务会收到图片请求和 IP 地址。音频分析和节拍游戏最高分保留在本机。
- **播放与导入。** YouTube 官方播放器接收正常播放请求。侧栏播放器会以项目网址作为嵌入请求的来源。启用自动导入后，扩展会读取受支持的音乐网站提供的当前曲目信息和播放状态。新增曲目的名称和艺人可能会发送给 iTunes 和 MusicBrainz，用于补充曲目信息。在音乐库中展开曲目的“制作人员”或点击“补全歌曲信息”时，扩展会将曲名和艺人发送给 MusicBrainz，用于查询词曲、编曲和制作人员；不会发送曲目时长，也不会批量获取。YouTube oEmbed 会收到你添加的视频 URL，用于查询标题和频道。导入 Spotify 曲目、专辑或播放列表链接前，须通过 OAuth 登录 Spotify。Spotify Web API 会收到链接中的 ID 和访问令牌。扩展也通过该 API 导入常听曲目。访问令牌和刷新令牌仅用于 Spotify 服务，退出登录会删除本机的令牌。不含 Spotify 连接的分发版本（包括 Chrome 应用商店版本）不会连接 Spotify，也不会读取 Spotify 页面。
- **数据来源。** MusicBrainz 提供的艺人标签采用 [CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/) 许可。这些标签用于设备上的个性化推荐，也可能随曲目分享给已批准的好友。GLOBAL 歌曲列表和共享的音乐偏好仅使用可以确认由你添加的标签。
- **推荐与好友。** 选择模式前不会连接 GLOBAL。仅接收模式会请求分享列表，点击试听时才获取音频。匿名分享模式会发送符合条件的曲目信息和评分、音乐偏好向量及坐标、列表版本和曲目数量。来自 Spotify 的曲目（带有 `sp:` 曲目 ID、Spotify ID、`sp:` 别名键，或来源为“Spotify”的曲目）不会用于 AI 标签、AI 查询曲名或 AI 歌曲偏好提示，不会发布到 GLOBAL，也不会包含在好友曲库分享中；之后再添加该曲目的 YouTube 链接也不会改变这一点，因为合并后的曲目仍保留 Spotify 的曲名、艺人和标签。正在播放此类曲目时，一起听不会共享任何内容。GLOBAL 列表不包含 Spotify ID、显示名称、长期好友标识或播放时间。已批准的好友可通过加密连接收到你的显示名称、公开标识，以及你允许分享的曲库、点赞和播放次数。中继协助建立连接，通信对端可看到你的 IP 地址。好友可能将匿名分享记录与你的好友身份关联。
- **一起听。** 仅在你创建或加入房间期间，参与者会通过 WebRTC 交换公开标识、签名和连接 ID。房主还会发送当前曲目信息、播放或暂停状态和播放位置。房主允许参与者控制播放时，参与者的播放操作和所选曲目的信息会发送给房主，由房主将结果分享给房间。房主退出或断开连接后，其余参与者中的一人会成为房主，并改为分享其播放状态。为验证交接，以前房主的公开标识和签名也会发送给参与者。邀请好友时，进入房间所需的信息通过加密的好友连接发送，接收方仅在内存中保留约 10 分钟。本机音频文件不会发送。知道邀请链接的人都可以加入并收到这些信息。你可以随时退出。
- **可选的创作与分享。** 完成服务设置并同意后，指定服务或点对点房间会收到完成音乐任务所需的信息，例如曲名、艺人、标签、好友混音所用的显示名称和标签，或作曲提示词，或请求歌词翻译与读音时正在显示的歌词行（默认关闭，只有在你对某首歌按下按钮并确认后才发送；不发送曲名、艺人和播放位置，结果在本机最多缓存 100 首、30 天，不会分享或备份），以及根据文字生成播放列表时输入的文字和音乐库中最多 300 首候补曲目的曲名、艺人与标签（每次发送前都会显示确认；不发送播放次数、点赞、播放时间和标识，输入的文字也不会保存）。配置的 API 密钥仅用于对应接口。扩展不会向其他用户提供 AI 模型，也不会接受来自房间的 AI 请求。向好友分享生成的曲目时，会发送曲名和加密音频。在 GLOBAL 发布符合条件的自创曲目须逐首同意，发布内容包括曲名、格式、大小、时长、音频和随机会话标识。从 GLOBAL 接收的试听目录和音频仅保留在会话内存中。停止分享后无法收回接收者已保存的副本。
- **可选的歌词与备份。** 启用歌词并授权后，扩展会向 LRCLIB 发送当前曲名、艺人、专辑、时长及标识扩展名称、版本和项目网址的请求头。请求不包含 Cookie 或来源网址。歌词在本机最多缓存 200 首，有效期为 30 天。开启保管库后，扩展会在本机加密曲库、已保存的电台（名称和起点：类型以及曲目信息或艺人名）、部分偏好和生成的歌曲，再同步至你配置的保管库。电台已播放的记录、队列和播放位置不会同步。好友密钥、服务凭据、服务请求的同意记录和缓存不参与同步。
- **本机处理和控制。** “回顾”只在本机记录今年和去年每天听完的歌曲及次数，不会发送，也不包含在保管库备份中；你可以关闭或清除该记录。可视化功能只在启用时在本机分析本机音源和你创作的曲目的音频，不录音或外传。不会获取或分析 YouTube 的音频。可选的网络诊断数据保留在设备内存中，供你主动复制或保存。你可以在设置中关闭自动导入、断开服务、停止分享、移除好友或清除本机数据。缓存按期限清理，其余本机数据保留至清除或卸载扩展。清除本机数据后，保管库中的备份仍保留在保管库内。[联系](https://github.com/tik-choco/tc-jukebox/issues)
