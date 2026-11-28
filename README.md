# TC Jukebox

Chrome／Edge／Brave などの Chromium 系ブラウザ向けの Manifest V3 拡張機能です。mistlib の WebRTC で好みが近いピアと共有曲を交換し、好みやいいねの重なりからおすすめを作ります。楽曲は YouTube の公式視聴ページで再生します。

基本機能はアカウント登録や Spotify Developer Dashboard のアプリ登録なしで利用できます。追加した曲の情報は Apple iTunes Search API と MusicBrainz で自動補完します。

- 全ユーザーが同じルーム ID `tc-jukebox` に参加します (シグナリング名前空間は tc-chat などの tik-choco アプリ群と共通)。
- 好みはタグから 64 次元ベクトルを作り、3 次元 (エネルギー・ムード・サウンド) の座標に削減して mistlib の位置に使います。好み空間で近いピアが「近くのピア」になります。
- 設計と推薦アルゴリズムの詳細は [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) を参照してください。

## 準備

ビルドには Node.js 22 以降、拡張機能には Chrome・Edge・Brave など Chromium 系ブラウザのバージョン 120 以降が必要です。開発版は `just install` でビルドし、ブラウザの導入画面を開けます。just は Windows では `winget install Casey.Just` または `scoop install just`、macOS では `brew install just` で入手できます。Windows の just レシピは Windows 標準の PowerShell (`powershell.exe`) を使用します。

リポジトリ直下で実行します。

```powershell
just install       # Chrome 向け
just install edge  # Edge 向け
just install brave # Brave 向け
```

初回のみ、開いた拡張機能ページでデベロッパーモードを ON にし、「パッケージ化されていない拡張機能を読み込む」からコピー済みの **dist-dev の絶対パス** を貼り付けて読み込みます。クリップボードにコピーできない環境では、表示されたパスを使ってください。2 回目以降は `just install` で更新し、拡張機能が自動で再読み込みされます。`just watch` を実行している間は、変更のたびに開発版を再ビルドして反映します。

開発版の名前は **TC Jukebox (Dev)** です。リポジトリに保存した開発用公開鍵で拡張機能 ID を固定します。任意の Spotify アカウント連携を使う場合は、表示される `https://<id>.chromiumapp.org/spotify` を Spotify アプリの Redirect URIs に登録してください。`just --list` でコマンド一覧、`just check` で型検査・テスト・本番ビルドを実行できます。

本番版をビルドする場合は PowerShell で次のコマンドを実行します。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
```

Chrome の `chrome://extensions`、Edge の `edge://extensions`、Brave の `brave://extensions` のいずれかでデベロッパーモードを有効にします。「パッケージ化されていない拡張機能を読み込む」で **dist** を選択してください。更新後は拡張機能と、開いていた Web ページを再読み込みします。

`npm.cmd run typecheck` で型検査、`npm.cmd run watch:dev` で開発版の監視ビルドを実行できます。同梱ライセンスは `dist/mistlib-LICENSE` と `dist/mistai-LICENSE` にあります。mistai は MPL-2.0 です。

## 使い方

1. ツールバーの TC Jukebox アイコンからダッシュボードを開きます。
2. 対象の音楽サイトで同じ曲を累計 30 秒聴くとライブラリに自動で追加されます。「ライブラリ」には YouTube URL、Spotify の曲・アルバム・プレイリスト URL と任意のタグを入力して追加できます。YouTube の視聴ページでミニプレーヤーの「＋ この曲を追加」も使えます。
3. 曲に「いいね」を付け、「共有する」を選ぶとピアに曲情報を共有します。「設定」で新しく追加する曲の既定値を変えられます。
4. 「おすすめ」で推薦理由を確認し、「おすすめミックスを再生」でいいね曲とおすすめを再生します。「ピア」と「好みマップ」では類似度や好みの位置を確認できます。
5. Web ページ右下のミニプレーヤーで再生を操作します。ヘッダーでドラッグ、右上の「−」で最小化できます。自動再生がブロックされたときは、前面に出た YouTube 再生タブの動画をクリックしてください。

## AI (任意)

「設定」→「AI (任意)」で使う AI を選べます。既定は「なし」で、AI がなくても曲の追加、メタ情報補完、再生、推薦、ピアとの共有を利用できます。

- **AI Network ルーム**を使うには、チャット対応の提供者が参加している AI Network の Room ID を入力して保存します。提供者と公開モデルを設定画面で確認できます。モデル名を空欄にすると、選んだ提供者の既定モデルを使います。
- **mistl** を使うには、同じ PC で mistl の OpenAI 互換 API を起動してから設定を開きます。「mistl が見つかりました」の「使う」を押し、モデルを選んで「AI の設定を保存」を押します。
- **別の OpenAI 互換 API** を使うには、Base URL (例 `http://127.0.0.1:6478/v1`) と、必要なら API キーを入力します。「モデル一覧を取得」でモデルを選び、保存します。HTTPS 接続先へのアクセスはブラウザーの許可画面で承認します。API キーはこのブラウザーの拡張機能の保存領域に記録されます。

有効にすると、メタ情報補完が済んだ曲のうち、タグが 3 個未満か、推薦の語彙に一致するタグがない曲を処理します。「今すぐタグ付け」で待機中の処理を開始でき、設定画面で最後の成功と失敗を確認できます。

曲名・アーティスト名・既存タグが、選んだ AI (ルームの提供者または指定 API) に送られます。YouTube 動画のタイトルを分割できずチャンネル名にフォールバックした曲は、AI の曲名候補を iTunes Search API で照合します。AI で補ったタグは、曲を共有している場合に既存の共有曲情報に含まれます。

## Spotify アカウント連携の設定 (任意)

通常は不要です。Spotify の再生履歴の上位曲をまとめて取り込みたい場合だけ、「設定」の「詳細: Spotify アカウント連携 (任意)」を開いて設定してください。URL からの取り込みと「情報を補完」は接続なしで使えます。

1. Spotify Developer Dashboard で Web API 用アプリを作成し、Client ID を控えます。
2. TC Jukebox の「設定」で「URI をコピー」を押し、コピーした URI を Spotify アプリの Redirect URIs にそのまま登録します。
3. TC Jukebox に Spotify Client ID を入力して「保存して接続」を押し、Spotify の認可画面を完了します。
4. 同じ折りたたみ内の「上位 50 曲を取り込む」で上位曲をいいね曲として追加できます。

Development Mode の Premium・許可ユーザー・利用可能エンドポイントの条件は Spotify の案内を参照してください。 [Spotify の移行ガイド](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide)

## 対応範囲と制限

- 普通の Web ページでミニプレーヤーを表示します。ブラウザー設定画面など、コンテンツスクリプトが許可されないページは表示対象外です。
- 自動取り込みは既定で有効です。Spotify、YouTube Music、Apple Music、SoundCloud、Amazon Music (`music.amazon.co.jp` / `music.amazon.com`) と、通常の YouTube の音楽動画が対象です。「設定」の「聴いた曲を自動で取り込む」で無効にできます。
- 同じ曲の再生時間を累計 30 秒数え、曲が変わるとカウンターをリセットします。一時停止中は数えません。拡張機能が開いた YouTube 再生タブは自動取り込み対象から除外します。通常の YouTube はジャンルが Music と判定された動画が対象です。
- 音楽サイト側の Media Session 情報や再生状態を取得できない曲は自動取り込みできない場合があります。Spotify URL のプレイリスト取り込みは最大 100 曲です。公開 embed の構造変更や公開範囲によって取得できない場合があります。
- 共有対象は「共有する」に設定した最大 150 曲のメタデータと評価です。好みのプロファイルと表示名もピアへ送信します。受け取った共有リストは最終確認から 7 日間保持します。
- P2P 接続には Nostr シグナリングと WebRTC を使います。ネットワークの制限によりピアと接続できない場合があります。
- YouTube ID のない曲は補完時にアーティスト名と曲名で YouTube を検索し、解決できなければ最初の再生時にも検索します。同名曲や別バージョンが選ばれる場合があります。
- YouTube の表示や DOM が変更された場合、動画情報の読み取りや検索結果の解決に影響する場合があります。
- 「設定」から Spotify の接続を解除し、このブラウザーに保存したライブラリや設定を消去できます。

## プライバシー

再生時間の確認は対象ページ内と拡張機能で行います。手動追加・自動取り込みの後のメタ情報補完では、曲名とアーティスト名を Apple iTunes Search API と YouTube 検索へ、アーティスト名を MusicBrainz へ送信します。取得結果はこのブラウザーに最大 500 件、30 日間キャッシュします。

自動取り込みの曲には取り込み元のサイト名と再生回数をローカル保存します。P2P で共有する曲は「共有する」の設定で決まり、YouTube ID または Spotify ID が解決するまで共有されません。取り込み元や再生履歴・日時は P2P へ送信しません。任意の Spotify 連携を有効にした場合は認可情報をこのブラウザーに保存し、上位曲の取得に Spotify Web API を使います。
