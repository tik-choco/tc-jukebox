# Chrome ウェブストアへのリリース

提出する版は[ストア審査前のチェックリスト](STORE_REVIEW.md)で確認します。

## Spotify アプリの作成と設定

Spotify 連携をログインボタンだけで使えるようにするには、公開者の tik-choco が Spotify アプリを用意し、その Client ID をビルド時に組み込みます。

1. Spotify Developer Dashboard でアプリを作成し、使用する API に **Web API** を選択します。アプリの設定画面で Client ID を確認します。[Spotify アプリの公式手順](https://developer.spotify.com/documentation/web-api/concepts/apps)
2. アプリの Redirect URIs に、開発版の `https://<開発版の拡張機能 ID>.chromiumapp.org/spotify` と、ストア公開用の `https://<ストアの拡張機能 ID>.chromiumapp.org/spotify` を登録します。開発版 ID は `scripts/dev-extension-key.txt` から計算され、`node scripts/build.mjs --dev` の表示と `dist-dev/dev-extension-id.txt` で確認できます。ストア版 ID は Chrome ウェブストアでアイテムを作成した後に確認し、公開前に登録します。URI は認可要求と完全一致させます。[Redirect URI の公式要件](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri)
3. ローカルでは環境変数 `TCJB_SPOTIFY_CLIENT_ID` に Client ID を設定してから、本番版または開発版をビルドします。PowerShell では次のように設定できます。

   ```powershell
   $env:TCJB_SPOTIFY_CLIENT_ID = "0123456789abcdef0123456789abcdef" # 実際の Client ID に置換
   npm.cmd run build
   node scripts/build.mjs --dev
   ```

4. GitHub の Settings → Secrets and variables → Actions → Variables で、リポジトリ変数 `TCJB_SPOTIFY_CLIENT_ID` を設定します。CI と Chrome Web Store のワークフローが本番パッケージへ引き継ぎます。ログ上の値をマスクするため、同じリポジトリ内の再利用ワークフローへシークレット入力として渡します。追加の Secret 登録は不要です。
5. Development Mode では、アプリの Settings → Users Management に利用者の名前と Spotify メールアドレスを登録します。未登録の利用者は認可を完了できても API が拒否される場合があります。アプリ所有者の Premium など、最新の利用条件も確認します。[Spotify の Quota modes](https://developer.spotify.com/documentation/web-api/concepts/quota-modes)
6. 広く公開する場合は、Spotify の申請資格を確認して Extended Quota を申請し、承認を得ます。現在は組織向けの審査条件があります。承認まで、Spotify 連携は登録済みの利用者向けとして案内します。[Extended Quota の申請条件と手順](https://developer.spotify.com/documentation/web-api/concepts/quota-modes#extended-quota-mode)

Client ID は公開識別子として拡張機能に含まれます。PKCE を使うため Client Secret は設定しません。未設定なら組み込みなしでビルドでき、不正な形式ならビルドが失敗します。ビルドログには組み込みの有無を表示します。

利用者は、組み込みがある場合は「Spotify でログイン」から連携できます。「詳細設定 (自分の Spotify アプリを使う)」で指定した Client ID が優先され、切り替えると再ログインが必要です。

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

## 更新を提出する

1. `just version patch` でバージョンを上げる。変更に応じて `minor`、`major`、または `x.y.z` 形式のバージョン番号も指定できる。
2. `just package` で本番ビルドを作成し、`release/tc-jukebox-<version>.zip` とその SHA-256 を生成する。
3. `just release-check` で本番ビルド、ZIP のサイズ、掲載・プライバシー文書を確認する。チェックが失敗した場合は提出前に修正する。
4. `just cws-upload` と `just cws-publish` で送信予定の操作を確認する。送信する段階で `just cws-upload confirm=yes` を実行する。アップロード処理中の場合は `just cws-status` で完了を確認する。
5. `just cws-publish confirm=yes` で審査へ提出する。承認されると既存の公開範囲で公開される。承認後に手動公開する場合は `node scripts/cws.mjs publish --publish-type STAGED_PUBLISH --confirm` を使う。初期配信率を指定する場合は `--deploy-percentage <0-100>` を指定する。公開範囲の変更は Dashboard で行う。[publish リファレンス](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish) · [公開範囲の公式ガイド](https://developer.chrome.com/docs/webstore/using-api#publish_an_item)
6. `just cws-status` または Dashboard で審査状況と公開中のバージョンを確認する。審査は Google が行い、CI が自動化するのは提出と状況取得まで。

### GitHub Actions から実行する

Actions の「Chrome Web Store」を開き、バージョン更新を含む ref を選んで「Run workflow」を実行する。通常の push と pull request では CI がパッケージを作成し、ZIP と SHA-256 を artifact に保存する。Chrome Web Store ワークフローは手動実行時に同じ ref からパッケージを作り、`release-check` に合格してから選択した操作に進む。

手動実行の既定は読み取り専用の `status`。送信する場合は、まず `upload` を `confirm=true` で実行し、アップロード完了後に同じ ref で `publish` を `confirm=true` で実行する。両方とも `confirm=false` で dry-run できる。environment に承認者が設定されている場合は、各実行で GitHub の承認が必要になる。
