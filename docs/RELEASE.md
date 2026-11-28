# Chrome ウェブストアへのリリース

## 初回だけ行う作業

1. Chrome ウェブストアのデベロッパーアカウントを登録し、Google アカウントの 2 段階認証を有効にする。
2. リポジトリ直下に `PRIVACY.md` を作成し、`docs/STORE_LISTING.md` に掲載情報と権限の用途を記載する。権限の説明には、マニフェストと同じ権限名・ホストパターンを各見出しまたは説明行に含める。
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
