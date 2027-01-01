# Chrome ウェブストアへのリリース

提出する版は[ストア審査前のチェックリスト](STORE_REVIEW.md)で確認します。

## Spotify 連携のビルド切り替え

ストア向けのビルドは、既定で Spotify 連携なし（YouTube 中心版）です。環境変数 `TCJB_SPOTIFY` で切り替えます。`on` / `off`（`1` / `0`、`true` / `false` も可）を指定でき、未設定または空は `off` です。本番版（`npm run build`、`just package`）も開発版（`node scripts/build.mjs --dev`）も同じです。不正な値ではビルドが失敗します。CI と Chrome Web Store のワークフローはこの変数を設定しないため、CI の成果物とストア提出用のパッケージは Spotify 連携なしになります。

Spotify 連携なしのビルドでは、`dist/manifest.json` から権限 `identity`、ホスト権限 `https://api.spotify.com/*`・`https://accounts.spotify.com/*`・`https://open.spotify.com/*`、content_scripts の `open.spotify.com` を外します。`TCJB_SPOTIFY_CLIENT_ID` を設定しても Client ID は組み込まず、ビルドログに無視したことを表示します。`public/manifest.json` は Spotify 連携ありの元のマニフェストのままで、`TCJB_SPOTIFY=on` を指定すると従来どおりのビルドになります。

初回のストア提出には、Spotify 連携なしのビルドを使います。Spotify のポリシー適合を確認するまで、この方針を維持します。

`node scripts/release-check.mjs` は、ビルドの種類を `Spotify 連携: 無効ビルド (Spotify なし)` または `有効ビルド` として表示します。無効ビルドでは、Spotify のホストや content_scripts の一致、`identity` が残っている場合と、Client ID が組み込まれている場合に失敗します。

## Spotify アプリの作成と設定（`TCJB_SPOTIFY=on` のビルドのみ）

次の手順は `TCJB_SPOTIFY=on` でビルドするときだけ必要です。Spotify 連携をログインボタンだけで使えるようにするには、公開者の tik-choco が Spotify アプリを用意し、その Client ID をビルド時に組み込みます。

1. Spotify Developer Dashboard でアプリを作成し、使用する API に **Web API** を選択します。アプリの設定画面で Client ID を確認します。[Spotify アプリの公式手順](https://developer.spotify.com/documentation/web-api/concepts/apps)
2. アプリの Redirect URIs に、開発版の `https://<開発版の拡張機能 ID>.chromiumapp.org/spotify` と、ストア公開用の `https://<ストアの拡張機能 ID>.chromiumapp.org/spotify` を登録します。開発版 ID は `scripts/dev-extension-key.txt` から計算され、`node scripts/build.mjs --dev` の表示と `dist-dev/dev-extension-id.txt` で確認できます。ストア版 ID は Chrome ウェブストアでアイテムを作成した後に確認し、公開前に登録します。URI は認可要求と完全一致させます。[Redirect URI の公式要件](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri)
3. ローカルでは環境変数 `TCJB_SPOTIFY=on` と `TCJB_SPOTIFY_CLIENT_ID` を設定してから、本番版または開発版をビルドします。PowerShell では次のように設定できます。

   ```powershell
   $env:TCJB_SPOTIFY = "on"
   $env:TCJB_SPOTIFY_CLIENT_ID = "0123456789abcdef0123456789abcdef" # 実際の Client ID に置換
   npm.cmd run build
   node scripts/build.mjs --dev
   ```

4. GitHub の Settings → Secrets and variables → Actions → Variables で、リポジトリ変数 `TCJB_SPOTIFY_CLIENT_ID` を設定します。CI と Chrome Web Store のワークフローが本番パッケージへ引き継ぎます。ログ上の値をマスクするため、同じリポジトリ内の再利用ワークフローへシークレット入力として渡します。追加の Secret 登録は不要です。ただしワークフローは `TCJB_SPOTIFY` を設定しないため、Spotify 連携ありの成果物が必要な場合は、ワークフローの環境変数に `TCJB_SPOTIFY=on` を追加する変更が別途必要です。
5. 2026-12-08 の発表で、Development Mode は **Personal** に名称が変わりました（旧名称: Development Mode。個人・趣味の利用向けで、1 アプリあたり最大 5 人）。Personal では、アプリの Settings → Users Management に利用者の名前と Spotify メールアドレスを登録します。未登録の利用者は認可を完了できても API が拒否される場合があります。
6. 広く公開する場合は **Business**（旧名称: Extended Quota Mode）が対象です。250K MAU の要件はなくなりましたが、KYB（事業者の確認）に合格する必要があります。審査待ちだった旧 Extended Quota の申請は、再申請が必要です。
7. 更新後の開発者向け規約とポリシーは、既存の開発者には 2027-01-07 から適用され、新規の開発者には登録時から適用されます。[発表](https://developer.spotify.com/personal/blog/2026-12-08-updates-to-spotify-for-developers) · [開発者ポリシー](https://developer.spotify.com/business/documentation/policy)

Client ID は公開識別子として拡張機能に含まれます。PKCE を使うため Client Secret は設定しません。未設定なら組み込みなしでビルドでき、不正な形式ならビルドが失敗します。ビルドログには組み込みの有無を表示します。

利用者は、組み込みがある場合は「Spotify でログイン」から連携できます。「詳細設定 (自分の Spotify アプリを使う)」で指定した Client ID が優先され、切り替えると再ログインが必要です。Spotify 連携なしのビルドでは、これらの設定項目を表示せず、利用者が指定した Client ID も使えません。

### Spotify 連携を有効に戻す前に確認すること

- [ ] Personal は最大 5 人までなので、ストアの一般の利用者には提供できません。広く提供するには Business が必要で、事業者として KYB に合格する必要があります。
- [ ] ポリシー III.14: Spotify Platform と Spotify のコンテンツを、AI モデルの学習や入力に使っていません。AI タグ付けや AI の曲の好みの入力に、Spotify 由来の曲を含めない動作を維持します。
- [ ] ポリシー III.9: Spotify のデータを別のサービスへ転送できる仕組みを設けていません（利用者本人のデータと自分のプレイリストのメタデータは例外）。
- [ ] ポリシー III.5: 別のサービスのストリームやコンテンツ（例として歌詞）と統合していません。YouTube で再生する TC Jukebox の設計がこれに当たらないか、確認が必要です。
- [ ] 未解決: Spotify 由来の曲名・アーティスト名を iTunes Search / MusicBrainz の情報補完と LRCLIB の歌詞検索へ送る動作は、Spotify 連携ありのビルドで現在も行っています。変更するか、問題がないかを確認します。
- [ ] [LISTING.md](store/LISTING.md)・英語・中国語の掲載情報、[PRIVACY.md](../PRIVACY.md)、[STORE_REVIEW.md](STORE_REVIEW.md) の Spotify の記述（権限の用途、データの使用、審査メモ）を連携ありの内容に戻します。

## 初回だけ行う作業

1. Chrome ウェブストアのデベロッパーアカウントを登録し、Google アカウントの 2 段階認証を有効にする。
2. リポジトリ直下に `PRIVACY.md` を作成し、`docs/store/LISTING.md` に掲載情報と権限の用途を記載する。権限の説明には、マニフェストと同じ権限名・ホストパターンを各見出しまたは説明行に含める。
3. `npm ci`、`just package`、`just release-check` を実行する。[Developer Dashboard](https://chrome.google.com/webstore/devconsole) で「新しいアイテムを追加」から ZIP をアップロードする。初回のアイテム登録は Dashboard で行う。
4. Dashboard の「ストアの掲載情報」と「プライバシー」で、説明、画像、権限の用途、データ利用の申告、プライバシーポリシー URL を入力する。「配布」で公開範囲を設定し、公開する段階で Dashboard から初回審査へ提出する。
5. Google Cloud のプロジェクトで Chrome Web Store API を有効にする。OAuth 同意画面を設定し、CWS アイテムを管理する Google アカウントで認証できるようにする。OAuth クライアントの種類に「ウェブ アプリケーション」を選び、承認済みのリダイレクト URI に `https://developers.google.com/oauthplayground` を追加する。
6. [OAuth 2.0 Playground](https://developers.google.com/oauthplayground) の設定で「Use your own OAuth credentials」を選び、作成したクライアント ID とシークレットを使う。スコープ `https://www.googleapis.com/auth/chromewebstore` を承認し、認可コードを交換してリフレッシュトークンを取得する。外部向けの OAuth 同意画面が Testing の場合、このスコープで発行されたリフレッシュトークンは 7 日で期限切れになる。[Google OAuth の有効期限](https://developers.google.com/identity/protocols/oauth2#expiration)
7. Dashboard の Publisher → Settings で publisher ID、アイテムの「パッケージ」タブで拡張機能 ID を確認する。
8. GitHub の Settings → Environments で `chrome-web-store` を作成し、利用可能なプランでは必要な承認者を Required reviewers に設定する。Environment secrets に下記 5 項目を登録する。ローカルで実行する場合は同名の環境変数を設定するか、`.env.cws.example` を `.env.cws` にコピーして値を設定する。環境変数が優先される。[GitHub の environment 設定](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)

| 設定名 | 値 |
| --- | --- |
| `CWS_CLIENT_ID` | OAuth クライアント ID |
| `CWS_CLIENT_SECRET` | OAuth クライアントシークレット |
| `CWS_REFRESH_TOKEN` | OAuth リフレッシュトークン |
| `CWS_PUBLISHER_ID` | CWS publisher ID |
| `CWS_EXTENSION_ID` | CWS 拡張機能 ID |

`.env.cws` や認証情報をコミットしない。トークンが失効した場合は再取得し、利用するローカル設定と GitHub Secret を更新する。

[初回掲載の公式手順](https://developer.chrome.com/docs/webstore/publish) · [CWS API の OAuth 設定](https://developer.chrome.com/docs/webstore/using-api)

## DID 保護の `main` への反映方針（2027-01-01 決定）

保存済みの DID を読めないときに新しい DID で上書きしない修正（`develop` で公開済みの `7515bbf`）は、`main` から分けたブランチに、この修正だけを移植して反映します。`develop` のほかの変更は含めません。

- **理由**: DID の上書きを防ぐには最小限の移植で足ります。ほかの変更を混ぜなければ、前の版に戻しやすくなります。
- **担当**: 移植、反映、動作確認は、既存タスク「tc-jukeboxの既存DID保護を公開ブランチに反映して拡張機能の動作を確認する」で行います。

## 更新を提出する

1. `just version patch` でバージョンを上げる。変更に応じて `minor`、`major`、または `x.y.z` 形式のバージョン番号も指定できる。
2. `just package` で本番ビルドを作成し、`release/tc-jukebox-<version>.zip` とその SHA-256 を生成する。
3. `just release-check` で本番ビルド、Spotify 連携の有無、ZIP のサイズ、掲載・プライバシー文書を確認する。チェックが失敗した場合は提出前に修正する。
4. `just cws-upload` と `just cws-publish` で送信予定の操作を確認する。送信する段階で `just cws-upload confirm=yes` を実行する。アップロード処理中の場合は `just cws-status` で完了を確認する。
5. `just cws-publish confirm=yes` で審査へ提出する。承認されると既存の公開範囲で公開される。承認後に手動公開する場合は `node scripts/cws.mjs publish --publish-type STAGED_PUBLISH --confirm` を使う。初期配信率を指定する場合は `--deploy-percentage <0-100>` を指定する。公開範囲の変更は Dashboard で行う。[publish リファレンス](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish) · [公開範囲の公式ガイド](https://developer.chrome.com/docs/webstore/using-api#publish_an_item)
6. `just cws-status` または Dashboard で審査状況と公開中のバージョンを確認する。審査は Google が行い、CI が自動化するのは提出と状況取得まで。

### GitHub Actions から実行する

Actions の「Chrome Web Store」を開き、バージョン更新を含む ref を選んで「Run workflow」を実行する。通常の push と pull request では CI がパッケージを作成し、ZIP と SHA-256 を artifact に保存する。Chrome Web Store ワークフローは手動実行時に同じ ref からパッケージを作り、`release-check` に合格してから選択した操作に進む。

手動実行の既定は読み取り専用の `status`。送信する場合は、まず `upload` を `confirm=true` で実行し、アップロード完了後に同じ ref で `publish` を `confirm=true` で実行する。両方とも `confirm=false` で dry-run できる。environment に承認者が設定されている場合は、各実行で GitHub の承認が必要になる。
