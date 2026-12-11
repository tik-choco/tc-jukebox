# Chrome ウェブストア掲載情報

最終更新日：2026年12月3日

Developer Dashboard に入力する内容の下書きです。実装やプライバシーポリシー（[PRIVACY.md](../../PRIVACY.md)）を変えたときは、ここも合わせて更新してください。

## 単一目的 (Single purpose)

好みの近い利用者と音楽ライブラリの情報を P2P で交換し、協調フィルタリングで新しい曲を見つけて、YouTube の公式プレーヤーで再生する。ライブラリ整理、歌詞、再生に連動する映像、任意の作曲・試聴と同期も同じ音楽体験に含まれます。

> Discover new music by exchanging music-library information with people who have similar taste over peer-to-peer connections, and play it with the official YouTube player.

作曲機能では、利用者が作った音楽をその場で試聴できます。曲ごとに公開を選ぶと、GLOBAL の参加者がその曲を発見し、試聴できます。フレンド共有、プレイリスト、歌詞、音に合わせたビジュアライザーも、曲を見つけて聴く体験を支えます。

## 説明文

### 日本語

**短い説明**

好みの近い人から新しい曲を見つけ、YouTube の公式プレーヤーで再生。ライブラリとプレイリストで曲を整理できます。

**詳しい説明**

TC Jukebox は、音楽を見つけて整理し、YouTube の公式プレーヤーで聴ける拡張機能です。

- 好みの近い利用者が共有した曲から、おすすめを見つけられます。「はじめに」で「参加しない」「受け取るだけ」「匿名で共有」から選べます。
- 曲の URL を追加し、ライブラリやプレイリストで整理できます。対応する音楽サイトで聴いた曲の自動取り込みは、同意した場合に有効になります。
- YouTube タブまたはサイドパネルで再生し、ミニプレーヤーで操作できます。ダッシュボードには再生キューや似た曲が表示されます。同期歌詞は任意で有効にできます。
- 招待して承認したフレンドと、選んだ曲の情報を暗号化された接続で共有できます。

共有や自動取り込みの設定は、いつでも変更できます。

### English

**Short description**

Discover music through peer recommendations, organize playlists, and listen with the official YouTube player.

**Detailed description**

TC Jukebox helps you discover and organize music and listen with the official YouTube player.

- Find recommendations from tracks shared by people with similar tastes. During setup, choose whether to stay disconnected, receive recommendations only, or share anonymously.
- Add tracks by URL and organize them in your library and playlists. You can opt in to automatically importing tracks you listen to on supported music sites.
- Listen in a YouTube tab or the side panel, and control playback with the mini player. See your queue and similar tracks in the dashboard. Turn on synced lyrics if you want them.
- Invite and approve friends to share selected track information with them over encrypted connections.

You can change your sharing and auto-import preferences at any time.

### 简体中文

**简短说明**

通过点对点推荐发现新音乐，整理曲库和播放列表，并使用 YouTube 官方播放器收听。

**详细说明**

TC Jukebox 是一款用于发现、整理音乐并通过 YouTube 官方播放器收听的扩展。

- 根据音乐品味相近的用户分享的曲目发现新歌。初次设置时，可以选择不参与、仅接收推荐或匿名分享。
- 通过网址添加曲目，并用曲库和播放列表整理音乐。经你同意后，扩展可自动导入你在受支持的音乐网站上收听的曲目。
- 在 YouTube 标签页或侧边栏收听，并用迷你播放器控制播放。在控制面板中查看播放队列和相似曲目，也可以选择开启同步歌词。
- 邀请并批准好友后，可通过加密连接向他们分享所选曲目的信息。

你可以随时更改分享和自动导入设置。

## プライバシーポリシーの URL

https://github.com/tik-choco/tc-jukebox/blob/main/PRIVACY.md
取得済みの公開ブランチで、URL の参照先が日本語・英語・簡体字中国語のポリシーを含むことを照合しました。提出前にログアウト状態での表示を確認してください。

## 権限の説明 (Permission justification)

### permissions

| 権限 | 理由 |
|---|---|
| `storage` | ライブラリ・評価・プレイリスト・設定・同意の記録を端末内に保存するため。 |
| `offscreen` | WebRTC による共有・同期を維持し、生成した曲や試聴音声を再生するため。データ消去時は保存領域の消去にも使う。 |
| `alarms` | 曲の情報の補完や P2P の再接続などを一定間隔で再開し、スリープタイマーの期限に再生を一時停止するため。 |
| `idle` | 推薦を有効にしている場合に、端末が操作可能な状態に戻ったとき推薦ネットワークへ再接続するため。 |
| `sidePanel` | サイドパネルに YouTube の公式埋め込みプレーヤーを表示して再生するため。 |
| `declarativeNetRequestWithHostAccess` | 拡張機能が開くサイドパネルの YouTube 埋め込みにだけ Referer（本プロジェクトの URL）を付けるため。付けないと埋め込みがエラー 153 で再生できない。ルールは拡張機能を起点とする埋め込みサブフレームのリクエストに限る。 |
| `activeTab` | ツールバーのメニューを開いたとき、そのタブのサイト名を取得して「このサイトでミニプレーヤーを表示」を切り替えるため。 |

### host_permissions

| ホスト | 理由 |
|---|---|
| `https://www.youtube.com/*` | 再生用の YouTube タブの操作、ミニプレーヤーの表示。 |
| `https://www.youtube-nocookie.com/*` | サイドパネルの YouTube 埋め込みに Referer を付ける declarativeNetRequest のルールのため。埋め込みには content script を配置せず、音声も取得しません。 |
| `https://itunes.apple.com/*` | 追加した曲の正式な曲名・長さ・ジャンルを補うため（iTunes Search API）。 |
| `https://musicbrainz.org/*` | 追加した曲のアーティストのタグを補うため。 |
| `https://music.youtube.com/*` | YouTube Music で再生中の曲の表示と取り込み（自動取り込みは同意時のみ）。 |
| `https://music.apple.com/*` | Apple Music で再生中の曲の表示と取り込み（自動取り込みは同意時のみ）。 |
| `https://soundcloud.com/*` | SoundCloud で再生中の曲の表示と取り込み（自動取り込みは同意時のみ）。 |
| `https://music.amazon.co.jp/*` | Amazon Music で再生中の曲の表示と取り込み（自動取り込みは同意時のみ）。 |
| `https://music.amazon.com/*` | Amazon Music で再生中の曲の表示と取り込み（自動取り込みは同意時のみ）。 |
| `https://data.tik-choco.com/*` | P2P の接続相手を見つけるための Nostr リレーの一覧（relays.json）を取得するため。 |
| `http://localhost/*` | 利用者が指定したローカルの作曲・タグ付けサービスの検出と HTTP 接続のため。 |
| `http://127.0.0.1/*` | 利用者がループバック IP で指定したローカル音楽サービスの検出と HTTP 接続のため。 |

### optional_host_permissions

| ホスト | 理由 |
|---|---|
| `https://lrclib.net/*` | 歌詞を有効にする操作で、再生中の曲の歌詞を取得するために要求する。 |
| `https://*/*` | 利用者が指定する作曲・タグ付け用の HTTPS API のホストは事前に決められない。ブラウザーには設定した個別ホストだけを要求し、モデル一覧と音楽機能のリクエストに使う。 |

### Spotify 連携を有効にしたビルドだけで使う権限（初回提出版には含まない）

`TCJB_SPOTIFY=on` でビルドしたときだけマニフェストに入ります。初回に提出する Spotify 連携なしのビルドには含まれないため、上の表には載せず、Dashboard にも入力しません。

| 権限・ホスト | 理由 |
|---|---|
| `identity` | 任意の Spotify 連携で、OAuth（PKCE）のログイン画面を開くため（`chrome.identity.launchWebAuthFlow`）。 |
| `https://api.spotify.com/*` | Spotify ログイン後に、アカウントの表示名や上位曲を取得し、曲・アルバム・プレイリストの URL から曲情報を取り込むため。 |
| `https://accounts.spotify.com/*` | 任意の Spotify 連携のトークン取得・更新のため。 |
| `https://open.spotify.com/*` | Spotify で再生中の曲を表示・取り込みし（自動取り込みは同意時のみ）、ミニプレーヤーで取り込む曲・アルバム・プレイリストのページを識別するため。 |

## リモートコード

使用しません。実行コードと WebAssembly は拡張機能に同梱しています。

## データの使用 (Privacy practices)

Developer Dashboard の「プライバシーへの取り組み」に次のとおり入力します。

### 扱うデータの種類

| 種類 | 該当 | 内容 |
|---|---|---|
| 個人を特定できる情報 | 該当する | フレンドに表示する名前（利用者が任意に決める）。承認したフレンドにだけ送る。 |
| 健康に関する情報 | 該当しない | |
| 財務情報と支払い情報 | 該当しない | |
| 認証情報 | 該当する | 任意の作曲・タグ付けサービスの API キー。端末内に保存し、そのサービスにだけ送る（Spotify 連携を有効にしたビルドでは、Spotify のアクセス・更新トークンも同様。初回提出版には含まない）。 |
| 個人的なコミュニケーション | 該当しない | |
| 位置情報 | 該当する（IP アドレス） | WebRTC の通信相手や接続先サービスに IP アドレスが伝わる。位置情報 API は使わない。 |
| ウェブ履歴 | 該当しない | 閲覧履歴は収集しない。対応サイトの再生制御や利用者が選んだ音楽 URL の取り込みでは URL を処理する。 |
| ユーザーのアクティビティ | 該当する | 同意した場合のみ、対象の音楽サイトで再生中の曲と再生状態を読み取り、ライブラリに追加する。再生回数やいいねは推薦に使う。 |
| ウェブサイトのコンテンツ | 該当する | 同意した場合のみ、対象の音楽サイトの再生情報から曲名・アーティスト・アルバム・アートワークの URL を読む。 |

### 作曲した曲の GLOBAL 公開と試聴

作曲した曲の GLOBAL 公開は既定オフで、自作の 12 MiB 以下の曲ごとに確認して同意した場合に有効になります。GLOBAL が「匿名で共有」の間、曲名・音声形式・サイズ・長さと音声を匿名の不特定の相手に送信します。公開 ID はセッションごとのランダム値です。プロンプト・モデル名・作成日時・DID・表示名・ハッシュ・端末内の曲 ID は送信項目に含みません。

相手は録音・保存できるため公開停止後の回収はできません。同じ音声を持つ人や共有済みのフレンドが GLOBAL 上の参加を見分ける可能性があり、WebRTC の相手には IP アドレスが見えます。

受信曲の内容は確認されていません。音声は「試聴」を押したときだけ取得し、目録とともにセッション中のメモリだけで扱います。拡張機能内での保存・ライブラリ追加はできず、履歴・聴取記録・おすすめ・プレイリスト・再共有・保管庫同期の対象にも入りません。セッション終了・GLOBAL 停止・同意の変更・データの全削除で破棄します。

### 歌詞（LRCLIB）

既定はオフです。確認ダイアログで同意し、ブラウザーで許可した場合のみ、歌詞を表示するために再生中の曲の曲名・アーティスト名・アルバム名・長さを LRCLIB（lrclib.net）に送ります。クライアント識別のため、`Lrclib-Client` ヘッダーで拡張機能名・バージョン・プロジェクトの URL も送ります。ライブラリ・好み・再生履歴・名前・DID・リファラー・Cookie は送りません。作曲した曲と GLOBAL の試聴は取得対象外です。歌詞のキャッシュは端末内のみ、最大 200 曲・30 日です。設定でオフにするか権限を取り消すと送信を停止し、データの消去でキャッシュと同意の記録を削除します。

### 再生・表示と外部サービス

- 対応サイトで再生中の曲と再生状態をミニプレーヤーやポップアップに表示し、操作を再生元タブに中継します。ライブラリへの自動追加は同意した場合に限ります。広告の検出は自動取り込みの報告を止めるために使います。
- 曲の情報補完では、曲名・アーティスト名を iTunes Search API に、アーティスト名を MusicBrainz に送ります。YouTube に追加した動画の URL を送ってタイトルとチャンネル情報を取得します。アートワークは表示時に画像の配信元から読み込みます。
- 任意の作曲やタグ付けなどでは、利用者が選んだルームの提供者、ローカルサービス、または許可した HTTPS API に、そのタスクに必要な曲情報やプロンプトを送ります。モデル・接続先・送信内容はプライバシーポリシーに記載しています。
- ビジュアライザーと「ビートロック」は、端末内の音源と作った曲の再生音声だけを端末内で解析します。YouTube の音声は取得・解析せず、再生位置に合わせた表示にします。ビートロックの最高得点はこの端末に保存します。

### ネットワーク診断ログ（任意）

開発者向けの情報を表示し、端末ごとの記録スイッチをオンにした場合だけ、ネットワークの診断ログを端末内のメモリに記録します。ログは外部に自動送信せず、利用者が設定からコピー・保存・消去できます。記録をオフにするとメモリ上のログを消去します。

### 申告 (Certifications)

- 承認された用途以外で第三者にユーザーデータを販売・移転しない。
- 単一目的と関係のない用途でユーザーデータを使用・移転しない。
- 信用力の判断や貸付の目的でユーザーデータを使用・移転しない。

## 審査メモ

- この版には Spotify 連携は含まれません。審査担当者は外部アカウントなしで主な機能を確認できます。
- 「はじめに」で GLOBAL は「参加しない」、自動取り込みはオフを選びます。ライブラリで公開されている YouTube の音楽動画 URL を手動で追加して再生します。再生・一時停止、ミニプレーヤーとサイドパネルの操作、プレイリスト作成と追加を確認できます。端末間のおすすめを試す場合は「受け取るだけ」に切り替えます。候補が届くまで、おすすめ画面にはその理由と次の操作が表示されます。

- 共有・自動取り込み・作曲・タグ付けサービスへの送信は、すべて「はじめに」または設定で利用者が選ぶまで行わない。
- 歌詞は別途同意した場合だけ有効になり、ブラウザーには LRCLIB への権限だけを要求する。
- 中央サーバーは無い。P2P の相手は他の利用者のブラウザー。

## content_scripts

YouTube の埋め込み（`www.youtube-nocookie.com`）には content script を配置しません。`www.youtube.com` の content script は再生操作・音量・再生状態の取得だけを行い、YouTube の音声や映像を取得・解析しません。YouTube 再生中のビジュアライザーは再生位置に合わせて動きます。音声解析は、拡張機能のページで再生する端末内の音源と作った曲だけを対象とし、表示中だけ端末内で行います。録音・保存・外部送信はしません。
