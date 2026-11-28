# TC Jukebox

Chrome／Edge／Brave などの Chromium 系ブラウザ向けの Manifest V3 拡張機能です。mistlib の WebRTC で好みが近いピアと共有曲を交換し、好みやいいねの重なりからおすすめを作ります。楽曲は YouTube の公式視聴ページで再生します。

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

開発版の名前は **TC Jukebox (Dev)** です。リポジトリに保存した開発用公開鍵で拡張機能 ID を固定します。表示される `https://<id>.chromiumapp.org/spotify` を Spotify アプリの Redirect URIs に登録してください。`just --list` でコマンド一覧、`just check` で型検査・テスト・本番ビルドを実行できます。

本番版をビルドする場合は PowerShell で次のコマンドを実行します。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
```

Chrome の `chrome://extensions`、Edge の `edge://extensions`、Brave の `brave://extensions` のいずれかでデベロッパーモードを有効にします。「パッケージ化されていない拡張機能を読み込む」で **dist** を選択してください。更新後は拡張機能と、開いていた Web ページを再読み込みします。

`npm.cmd run typecheck` で型検査、`npm.cmd run watch:dev` で開発版の監視ビルドを実行できます。同梱する mistlib のライセンスは `dist/mistlib-LICENSE` にあります。

## 使い方

1. ツールバーの TC Jukebox アイコンからダッシュボードを開きます。
2. 「ライブラリ」に YouTube URL と任意のタグを入力し、曲を追加します。YouTube の視聴ページでミニプレーヤーの「＋ この曲を追加」も使えます。
3. 曲に「いいね」を付け、「共有する」を選ぶとピアに曲情報を共有します。「設定」で新しく追加する曲の既定値を変えられます。
4. 「おすすめ」で推薦理由を確認し、「おすすめミックスを再生」でいいね曲とおすすめを再生します。「ピア」と「好みマップ」では類似度や好みの位置を確認できます。
5. Web ページ右下のミニプレーヤーで再生を操作します。ヘッダーでドラッグ、右上の「−」で最小化できます。自動再生がブロックされたときは、前面に出た YouTube 再生タブの動画をクリックしてください。

## Spotify の設定

1. Spotify Developer Dashboard で Web API 用アプリを作成し、Client ID を控えます。
2. TC Jukebox の「設定」で「URI をコピー」を押し、コピーした URI を Spotify アプリの Redirect URIs にそのまま登録します。
3. TC Jukebox に Spotify Client ID を入力して「保存して接続」を押し、Spotify の認可画面を完了します。
4. 「ライブラリ」の「Spotify から取り込む」で上位 50 曲をいいね曲として追加できます。「情報を補完」は曲のアートワーク・長さ・取得できるジャンルを追加します。

Development Mode の Premium・許可ユーザー・利用可能エンドポイントの条件は Spotify の案内を参照してください。個別アーティスト API への切り替えにも対応します。 [Spotify の移行ガイド](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide)

## 対応範囲と制限

- 普通の Web ページでミニプレーヤーを表示します。ブラウザー設定画面など、コンテンツスクリプトが許可されないページは表示対象外です。
- 共有対象は「共有する」に設定した最大 150 曲のメタデータと評価です。好みのプロファイルと表示名もピアへ送信します。受け取った共有リストは最終確認から 7 日間保持します。
- P2P 接続には Nostr シグナリングと WebRTC を使います。ネットワークの制限によりピアと接続できない場合があります。
- Spotify 曲は最初の再生時に、アーティスト名と曲名で YouTube を検索します。最初に見つかった通常の動画を使うため、同名曲や別バージョンが選ばれる場合があります。
- YouTube の表示や DOM が変更された場合、動画情報の読み取りや検索結果の解決に影響する場合があります。
- 「設定」から Spotify の接続を解除し、このブラウザーに保存したライブラリや設定を消去できます。
