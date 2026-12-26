# TC Jukebox アーキテクチャ

好みが近い人の曲リストを mistseed と mistlib を使って匿名で P2P 共有し、協調フィルタリングで知らない曲を推薦する Chrome 拡張機能 (Manifest V3)。
再生には YouTube の公式埋め込みプレーヤーと視聴ページを使う。閲覧中のページ右下にドラッグ可能なミニプレーヤーを常駐させる。

## 同意と通信の開始

`consent = { version, decidedAt, global, autoImport, allSites }` を chrome.storage.local に保存する。説明の現在版は `CONSENT_VERSION = 1`。未保存または旧版では未同意として GLOBAL のリース、自動取り込み、AI・フレンド・保管庫の通信を開始しない。初回インストールと旧版からの更新時に既存タブ再利用で `dashboard.html#welcome` を開く。ポップアップ、ミニプレーヤー、サイドパネルでも案内する。

GLOBAL は `off`、`receive`、`share` の選択を必須とする。`off` はルームに参加せず、`receive` は hello を受けて list-req を送り受信リストを既存の推薦関数へ渡す。receive では hello・list・好み座標・AOI 更新を送らない。`share` だけが従来の hello と共有リストを送る。モード変更は直ちに送信へ反映し、off はリースを解放する。

共有と自動取り込みの既定はオフ。`anonShareV2` は既存の全曲の shared と shareByDefault を false に戻す。公開前のため以前の個別選択を区別しない。share を選んだときは全曲共有か個別選択かを確認し、全曲共有なら低評価以外に適用する。曲ごとの shared は share モードの送信対象だけを決める。

## 全体構成

ミニプレーヤーは対応する音楽サイトのみに表示する。ほかのサイトでもツールバーメニューから再生を操作できる。

`content/nowplaying.ts` は consent.autoImport が有効になるまで Media Session を参照せず、storage.onChanged で即座に停止する。対象ページの DOM・URL を収集せず、Media Session の曲情報と再生状態を用いる。無効化した後の再開は聴取カウンターを初期化する。

AI の送信直前にはタスクで解決した接続先とモデルを `aiConsent` と照合する。接続先・モデルまたは使用する API キーを変更した場合は再確認する。API キーの平文保存を設定画面に説明する。データ消去時は通信とキューを停止したうえで chrome.storage.local / session、拡張機能オリジンの IndexedDB、offscreen の localStorage を消去する。DID、フレンドの鍵と招待、保管庫のコードも削除し、未同意の「はじめに」へ戻る。

```text
 [任意のWebページ]                         [YouTube 再生タブ (新規/採用)]
  content/overlay.ts                         content/youtube.ts
  ミニプレーヤー (Shadow DOM)                 <video> の再生/一時停止/シーク/終了検知
        │ Port "overlay"                          │ Port "yt"
        ▼                                         ▼
 ┌──────────────── background/index.ts (service worker) ────────────────┐
 │ 単一の書き込み主体。chrome.storage.local に状態を保存                  │
 │  library / peers / recommendations / settings / player                │
 │  player.ts: キュー・再生先の制御       shared/metadata.ts: 自動補完    │
 │  core/recommender.ts: 推薦計算 (ピア/ライブラリ変化時に debounce 1s)    │
 └───────────────┬───────────────────────────────────────────────────────┘
                 │ chrome.runtime.sendMessage (target: "offscreen"/"background")
                 ▼
  offscreen/offscreen.ts  (chrome.offscreen, reason WEB_RTC)
  @tik-choco/mistseed — 1 ノードで GLOBAL、AI、招待、フレンドのルームを管理
        ⇅ Nostr シグナリング + WebRTC (tik-choco 共通名前空間)
  他のピアの TC Jukebox
```

- MV3 の service worker では WebRTC が使えないため、WASM の初期化と mistseed の単一ノードは offscreen document に置く。Web Locks で多重起動を防ぎ、GLOBAL と AI の参加と購読はそれぞれ `acquireRoom` と `subscribeRoom` で管理する。
- シグナリングは mistseed の `mistSignalingConfig()` が返す tik-choco 共通の公開名前空間と `nostr_auto` モードを使う (招待用の値は公開値で、資格情報ではない)。拡張機能は CSP で許可する `wss://` とループバック (`localhost` / `127.0.0.1`) の `ws://` を `relays.json` から選び、ループバックを先頭にして渡す。mistlib はループバックへ先に接続し、どれにも接続できない場合に公開リレーを試す。一覧を取得できない場合は内蔵の 3 件を使う。
- 通信上のピア ID は mistseed の `currentNodeId()` が生成し、ページメモリと `sessionStorage` に保持する。`nodeIdKey` は offscreen document ごとに生成する。拡張機能内メッセージの `nodeId` は `chrome.storage.session` にある別の照合用 ID で、旧版の永続 `nodeId` は移行時に削除する。
- `popup.html` はツールバーのアイコンから開く Preact のメニューで、再生操作とクイック設定を扱う。`dashboard.html` はメニューから開き、ホーム・ライブラリ・おすすめ・フレンド・ミックス・プレイリスト・ピア・好みマップ・設定を扱う。すでに開いているダッシュボードは再利用する。

### 接続に失敗したときの再試行

ローカルリレーがない環境でも、公開リレーで参加に成功すれば、そのまま同じ接続を使う。両方が使えないときは、拡張機能による起動、再参加、文書の再作成を有限回で止める。表の回数は初回の試行を含まない。

| 経路・きっかけ | 待ち間隔とバックオフ | 上限 | 停止・再開条件 |
| --- | --- | --- | --- |
| リレー一覧の取得に失敗、空、または 5 秒でタイムアウト | 同じ起動内で内蔵リレー一覧へ切り替える | 取得は起動時に 1 回 | 一覧を決めたら取得終了。リレーの接続・切り替え・ソケット単位の再接続は `nostr_auto` に委ねる |
| 通信文書のノード初期化に失敗、または起動ロックを取得できない | 1 秒から倍増、最大 5 分 | 10 回 | 起動成功、文書終了、データ消去、上限到達で停止。上限到達後はおすすめの再試行操作から再開できる |
| おすすめルームの参加失敗、30 秒のタイムアウト、全切断、またはトポロジー更新で離脱を検出 | 1 秒から倍増、最大 5 分 | 10 回 | 参加成功、機能の無効化、文書終了、上限到達で停止。60 秒以上の参加後の切断、機能の再有効化、上限到達後の再試行操作で回数をリセット |
| 復帰・オンライン通知、おすすめの再試行操作 | 参加済みで相手がいない場合の自動再参加は 30 秒以上。手動操作は通常の指数バックオフを使う | おすすめルームの残り回数を共用 | 相手と通信中ならその接続を維持する。参加中や予約済みの試行はそのまま進める。上限到達後の起動や参加は手動で再開できる |
| フレンド機能の初期化に失敗、または 30 秒の初期化タイムアウト | 5 秒から倍増、最大 5 分 | 10 回 | 初期化成功、文書終了、データ消去、上限到達で停止 |
| フレンド・招待ルームの参加失敗、タイムアウト、全切断、または未参加を検出 | 1 秒から倍増、最大 60 秒。15 秒ごとの確認やフレンド操作で、待ち時間を過ぎたルームを再参加させる | ルームごとに 10 回 | 参加成功、ルームの削除・招待の期限切れ、文書終了、上限到達で停止。SDK の参加は 30 秒、フレンド側の監視は 60 秒で打ち切る。60 秒以上安定して参加したルームは回数をリセット |
| AI ルームの参加失敗、30 秒のタイムアウト、全切断、トポロジー更新での離脱検出、または接続通知の送信失敗 | 5 秒から倍増、最大 5 分 | ルームごとに 10 回 | 参加成功、接続先の変更、文書終了、上限到達で停止。60 秒以上の参加後に再度切断した場合は回数をリセット |
| 作曲の提供者が見つからず、ジョブもまだ始まっていない | 最初の要求から 5 秒以上空けて再参加し要求する | 操作ごとに 1 回 | ジョブの進捗を受け取った、同意が変わった、キャンセルした、または期限に達した場合に停止 |
| 通信文書がない、作成に失敗、または接続設定の配信に失敗 | 30 秒から倍増、最大 5 分。ブラウザーのアラームとセッション状態で待ち時間を保持 | 5 回 | 設定の配信成功で再試行を止め、同じ文書が 60 秒後も存在すると回数をリセット。上限到達後は待ち時間を過ぎてから手動で再開できる。データ消去で停止 |

通信文書の準備完了通知、ブラウザーの起動・復帰、設定やライブラリの更新、画面からの要求は、同じ文書の作成上限を共有する。共有を取り消した設定を文書に届けられないときはその文書を閉じ、次の作成には通常の待ち時間を適用する。通常のルーム参加失敗からは同じ文書で復旧を試みる。保管庫の 60 秒ごとの確認では利用可能な提供者からデータを取得し、ルーム参加は保管庫側の接続管理に委ねる。

## ダッシュボードの設定

設定は「一般」「外観」「プライバシー」「連携」「AI」「バックアップ」「詳細」の順に並べる。同意が未完了の場合、利用方法のフォームはタブの上に表示する。現在のタブは `#settings/<id>` で表し、直接開いた場合や再読み込み時にも復元する。従来の `#settings-overlay` は「一般」のミニプレーヤー表示スイッチ、`#settings-overlay-site=...` は指定サイトの「再表示」にフォーカスする。

設定内のタブ切り替えでは入力中の下書きを保持する。一般の保存ボタンは表示名に対応し、開発者向け情報のスイッチは「詳細」で即時保存する。ほかの設定は各節の保存操作に従う。

外側の設定タブはページ上部に置き、mistai の「接続」「タスク」は AI の設定面の中に置く。外側は左右の矢印と Home・End で移動でき、通常の Tab キーでは選択中のタブだけにフォーカスが入る。[WAI-ARIA Tabs Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)

## ビジュアライザーとビートロック

「再生中」の `src/dashboard/visualizer/` は、offscreen の `local` 出力（端末内の音源と AI 曲）を `captureStream` で解析した数値フレームを受け取り、ball・spray・spectrum を描画する。YouTube（再生用タブと埋め込み）の音声は取得・解析しない。YouTube には解析用の content script を配置せず、background も YouTube 由来の解析接続を受け付けない。YouTube の再生中は再生位置に合わせた代替表示だけを使う。リリース前チェックは、youtube.com・youtube-nocookie.com に対する content script の `captureStream`・`createMediaElementSource` と、埋め込みへの注入がないことを確認する。「ミニゲーム」は既定でオフで、同じ解析フレームを使う「ビートロック」を背景の上の 2D キャンバスに重ねる。帯域エネルギーと立ち上がりから抽象的な的を出し、最大 8 個のロックを離すと推定した次の拍、推定できない間は 125ms 刻みで命中させる。

`game/engine.ts` にシード付き乱数、出現・移動・ロック・発射・得点・見逃し・曲の区切りを持つ DOM 非依存のロジックを置く。入力と描画は別モジュールで扱い、的は最大 24 個に制限する。再生停止・非表示・ゲーム終了で進行を止め、曲が変わると結果を短く表示する。配色は既存の `palette.ts` を使い、命中の光も `policy.ts` / `brightness.ts` の共通制限を通す。reduced-motion では移動と演出を抑え、得点とコンボは間引いた `aria-live="polite"` で伝える。最高得点だけを `chrome.storage.local` の `beatLockHighScore` に保存し、保管庫同期の対象には含めない。

## テーマと外観

文章と同意・OS の外観への追従は HIG、色の役割名は M3、浮いた操作の層は Liquid Glass に沿う。テーマはライトとダークの色トークン一式を持ち、明るさの選択とは独立する。`src/shared/theme-colors.ts` の `THEME_PRESETS` に11種類の ID、日本語・英語の表示名、両外観のスウォッチ、カスタム作成用の元の色をまとめる。外観設定はテーマをラジオカードで一覧表示し、矢印キーで切り替えられる。追加プリセットからカスタムテーマを作るときは、ライトの primary とダークの surface を元の色にする。

`src/shared/ui.css` の既定は低彩度の灰青アクセントと中立色の「標準」。面・文字・ロゴを落ち着いた色にし、アートワーク由来の環境光を無効にする。曲が変わるたびの色の変化を抑え、作業中の視覚的な負担を減らす。従来の色と発光は「ネオン」に保持し、「設定」→「外観」→「ネオン」で戻せる。追加プリセットは指定色を面・塗りに使い、文字・操作に必要な境界は別のトークンでコントラストを確保する。ビジュアライザーにもプリセットの色を使う。配色と派生トークンは [プリセットの配色](THEME_PALETTES.md) を参照。

CSS の `:root` と `:host` に対のセレクターを定義し、`data-theme`、`data-appearance` を見て色の変数を上書きする。カスタムは検査済みの元の色から生成した固定キーの CSS 変数を style 属性に設定する。ダッシュボード、ポップアップ、サイドパネルは `document.documentElement`、ミニプレーヤーは閉じた Shadow DOM 内の `.theme-root` に共通の `installTheme` を適用する。ミニプレーヤー用の CSS は `overlayThemeCss` でセレクターを `.theme-root` に変換する。`chrome.storage.onChanged` と `prefers-color-scheme` の変更に追従し、明るさを固定しているときは固定値を使う。CSS に標準の既定値を持ち、拡張機能の画面では描画前に検査済みのローカルキャッシュを同期的に適用し、その後 `chrome.storage.local` を確認する。ミニプレーヤーは初期設定を取得してから表示する。

本文は OS のシステムフォントを使う。ロゴは `data-theme` に対応する SVG パスを使い、表示書体は開発時に字形へ変換する。強制配色時のロゴは `CanvasText` で描画する。ビルド時には [サードパーティ通知](THIRD_PARTY_NOTICES.md) とライセンス全文を配布 ZIP に含める。

カスタムテーマはアクセントと面の色味の 2 色から両方の外観を生成する。面を白または暗い中立色へ混ぜ、文字・アクセント・境界の色を生成する。文字と操作部の派生色は黒または白へ明度を調整し、実際に出力する `#rrggbb` の相対輝度でコントラストを再検査する。文字は 4.5 対 1、非文字は 3 対 1 以上を保ち、変更が必要なときは編集画面で短く知らせる。アクセントがエラー色に近いときはエラー色相を離す。プレビューでライトとダークを確認でき、保存して適用するまでは編集中の色を他の画面へ送らない。

`settings.theme`、`settings.appearance`、`settings.customThemes` を `chrome.storage.local` に保存する。カスタムは最大 8 件、名前は前後の空白を除いた 1〜40 文字、色は `#rrggbb` のみ。ID と名前も検査し、未知のキーを除去する。不正な設定は標準・システムに従うへ戻す。任意の CSS 文字列を受け付けず、生成した変数だけを設定する。編集画面は作成、名前の変更、複製、確認付きの削除を備える。

保管庫の同期対象の設定は `vault-settings-fields.ts` の明示的なリストで決まる。テーマ、カスタムテーマ、明るさは端末ごとの表示環境と好みを保つため端末内に保存する。公開前の既存データでもテーマが未設定なら標準へ移行する。`prefers-contrast: more`、`forced-colors`、`prefers-reduced-transparency` の既存の配慮を全テーマで使い、コントラストのテストは全プリセットと極端な元の色から生成したカスタムをライト・ダークの両方で検査する。

## 定数 (src/core/constants.ts)

| 名前 | 値 | 意味 |
|---|---|---|
| `JUKEBOX_ROOM_ID` | `"tc-jukebox"` | 全ユーザー共通のルーム ID |
| `FEATURE_DIM` | 256 | 符号付き feature hashing の次元数 |
| `WORLD_SCALE` / `AOI_RANGE` | 100 / 45 | 好み座標 (-1..1) → mistlib 座標、AOI 半径 |

## 推薦アルゴリズム

1. **曲の特徴量** (`core/features.ts`) は符号付き feature hashing で 256 次元ベクトルにする。静的語彙 (`core/tag-vocabulary-data.ts`) は正規名・別名・直接の親・座標を持つ。`resolveTag` はタグ全体を正規名・別名に照合し、完全一致しない場合に `/` で区切って各部分を個別に解決する。例えば `singer/songwriter` は単一の別名で、`hip-hop/rap` は `hip hop` と `rap` の 2 特徴になる。保存済みのタグはそのまま使う。
   完全一致した正規名と、未解決タグ・各部分の語彙検索用正規化キーは重み 1.0 でハッシュする。例えば未解決の `nu-disco` と `nu disco` は同じキーを使う。未解決部分で語句が見つかった場合は最長の非重複一致を選び、各正規名を 0.7 で追加する。日本語の別名は全体または `/` で区切った部分との完全一致だけを使う。直接の親 1 段を 0.5 で追加し、同じ正規名への加算は曲ごとに最大の重みを採用する。アーティストの重みは 0.6。語句は索引で照合し、直近に追加した最大 4,096 件の解決結果を保持する。
   現行語彙では、直接の親子・兄弟を除く正規名の組のうち `|cos| ≥ 0.3` となる割合は 256 次元で 0.90%、64 次元で 4.19%。共有する特徴が同じでも、衝突の符号によって類似度は上下する。
   `node scripts/tag-collisions.mjs` で現行次元を集計でき、`node scripts/tag-collisions.mjs 64` で 64 次元も比較できる。語彙を変更したときは再実行する。
   ベクトルまたは座標が変わる変更では `PROTOCOL_VERSION` を上げ、`test/tag-vocabulary.test.ts` の対応表に新しい版の指紋を追加する。指紋の対象は語彙データ、`FEATURE_DIM`、特徴と座標の重み、射影のシード、全正規名と検査用入力の `trackVector`・`trackPosition`（小数第 8 位まで）。検査用入力に現れない変化はこのテストの検出範囲外なので、解決分岐を追加したときは、その分岐を通る検査用タグも追加する。
2. **3 次元の好み座標**: X=エネルギー、Y=ムード、Z=サウンド(アコースティック↔エレクトロニック)。
   各タグと複合名の各部分について最も具体的な一致の座標を取り、座標がない項目は親をたどって最初の座標を継承する。曲内で座標を解決できた正規名を一度ずつ平均し、固定シードのランダム射影 (256→3) と 85 対 15 で混ぜる。座標のあるタグがなければ射影を 0.5 倍する。
   親は、そのタグの曲の大半が親ジャンルの音に聞こえる場合に設定する。版 4 では `children's music`、`holiday`、`orchestra`、`flamenco`、`afrobeat` の親を外し、固有座標または継承していた座標を保持した。`experimental`、`christian`、`religious` には旧親の座標を復元した。`doom metal`、`soft rock`、`chillstep`、`dungeon synth`、`trot`、`acid jazz`、`jazz fusion`、`reggaeton` には固有座標を設定した。電子系は `hardcore techno` と `edm trap` を `electronic` の下に置き、`hardcore punk` は `punk`、`trap` は `hip hop` の下に置く。曖昧な `hardcore` は親を持たない。

   版 5 では `gospel`、`new age`、`ska` の親を外した。`gospel` と `new age` は継承していた座標を保持し、`ska` は `reggae` よりエネルギー（X）が高い `[0.6, 0.65, -0.4]` に設定した。`ska punk` の親は `punk`。
3. **ユーザーの好み**: ライブラリの各曲を重み付け平均 (いいね +1、再生 +0.08/回、スキップ −0.15/回、嫌い −1)。
4. **mistlib の位置 = 好み座標 × WORLD_SCALE**。mistlib の AOI (Area of Interest) に入ったピアが「好みが近い近くのピア」になる。
5. **協調フィルタリング** (`core/recommender.ts`) のピア類似度は 0.6·cos(256次元) + 0.4·いいね曲の重なり (近くのピアは ×1.15)。
   `cf(t) = Σ_評価者 sim·rating / (Σ_評価者 sim + 1)` (値域固定の縮小推定)、`score = 0.65·cf + 0.35·内容類似`、同アーティスト連続を減衰。
6. GLOBAL ピアは最後の確認から 7 日間、最大 50 件をキャッシュして推薦に使う。
7. `shared/friend-recommendations.ts` の `recommendationsWithFriends` はフレンドの受信済みリストを `PeerState` に変換し、フレンドの類似度を 1.2 倍にして既存のスコア計算に渡す。フレンドがいいねした曲には表示名を使った推薦理由を付ける。最後に取得したリストはオフライン中も使い、フレンド解除時に取り除く。

## GLOBAL の P2P プロトコル (src/core/protocol.ts)

JSON 文字列を `DELIVERY_RELIABLE` で送る。`PROTOCOL_VERSION = 5` とし、受信は `decodeWire()` で版と好みベクトルの長さを検査する。版の異なるメッセージは破棄する。`hello` のベクトルは送信直前に各要素を小数第 4 位に丸める。3 次元座標と手元で計算したプロファイルは元の精度を使う。

保存済みの GLOBAL ピアは `chrome.storage.local` の `peersProtocol` でまとめて版を管理する。版印のない旧データや版の異なるデータを読み込むと、ピアと派生推薦・オンライン ID を除外する。background の初回起動で該当するキャッシュを空にして現行版の印を保存するため、同じ版での後続起動では受信済みピアが残る。保存時と起動時は `MAX_STORED_PEERS`（50 件）を適用し、`lastSeen` の新しい順、同時刻なら ID の昇順で保持する。件数超過で外れたピアは、期限切れの場合と同様にオンライン ID から外し、残ったピアとフレンドのデータから推薦を再計算する。新しいピアの保存時にも現行版の印を付ける。移行の書き込み先はこのキャッシュに限る。全データ消去後の通常の読み込みでは版印を書き込まない。フレンドは既存のワイヤで曲一覧を送受信し、ベクトルと座標を受信側で再計算する。

`writeLocal` の保存が `QUOTA_BYTES` で失敗した場合は、ライブラリなどの保存を優先する。まず `lyricsCache` を削除して再試行し、まだ容量を超える場合は `peers`・`recommendations`・`onlinePeerIds` を空にして同じ保存に含める。最後の書き込みも容量を超えた場合は最初のエラーを返す。background は保存できた内容をメモリにも反映する。歌詞取得時のキャッシュ書き込みが容量を超えた場合は、取得済みの歌詞をそのまま表示する。

| メッセージ | 送信 | 内容 |
|---|---|---|
| `hello` | share のルーム参加時・ピア接続時 (宛先指定)・好み変化時・60 秒ごと (ブロードキャスト) | profile{vector, position}, rev (共有リスト版番号), count |
| `list-req` | hello の rev が手元のキャッシュと違うとき、その相手へ | — |
| `list` | share の list-req への返信 (相手が receive でも宛先指定) | rev, tracks: {track, rating}[] (最大 150 曲) |

保存済みの一覧が整理された相手は、同じ `rev` を再度受け取った場合にも一覧を要求できる。

共有候補は `shared: true` かつ YouTube ID がある通常曲で、Spotify 由来の行 (`hasRestrictedSpotifyMetadata`) は除く。低評価または評価値 0 の曲を除く。候補が 150 曲を超える場合は、受信側の評価から推定した重みを使い、選択済みの曲のベクトルと座標の平均がライブラリ全体に近づく曲を 1 曲ずつ加える。ほぼ同じ誤差ならいいね、曲の重み、追加日時の新しさ、ID 順で決める。選定に使う再生回数を 3 回、スキップ回数を 2 回、ライブラリ平均の各成分を 0.005 刻みにして、小幅な履歴変化による入れ替わりを抑える。一覧は曲 ID 順に固定し、掲載する曲情報・評価の JSON が変わったときに `rev` を進める。

送信する曲データはメタデータと評価で、再生履歴・日時・取り込み元はローカルに保存する。`hello` の好みプロファイルは AI 曲を除いたライブラリから算出する。曲ごとの共有設定は `list` への掲載に適用する。アートワーク URL は HTTPS の YouTube / Spotify CDN と、`i1.sndcdn.com`、`lh3.googleusercontent.com` に限定する。許可外の画像には既存のフォールバックを表示する。

GLOBAL では表示名、DID、DID の署名を送らない。旧クライアントの `hello` に `name` があれば受信時に破棄する。画面には「匿名のリスナー」と短いピア ID を表示する。公開 DID の通知先は background で、鍵を含む DID レコードは拡張機能オリジンの `localStorage` に置く。mistseed の共有ストレージへ渡すと鍵も含めたレコードが書き出されるため、DID の生成と復元には mistseed のローカル保存経路を使う。保存済みのレコードを読めない場合は、新しい DID で上書きせずフレンド機能の開始を失敗させる。

## 署名付きメッセージ (`src/core/signed-frame.ts`)

- フレンドと一緒に聴くのメッセージは、すべて `<TC Signed Envelope v2 の peer>\n<本文の JSON>` の形で送る。封筒の `body` は本文の SHA-256 (`sha256`) を持つ。本文は封筒の 7,800 バイトの上限を超えることがあり、再生位置に小数も含むため、封筒の外に置く。`type` はフレンドが `tc-jukebox:friend`、一緒に聴くが `tc-jukebox:listen`。
- transport が報告する送信元 ID は、宛先と流量制限にだけ使う。操作の許可は、そのメッセージに署名した DID だけで決める。受信側は署名、ルーム、送信元と宛先のピア ID、`type`、本文のハッシュを検証し、用途ごとの認可のあとで nonce を登録する。同じメッセージは 1 回だけ受け付ける。
- 送信側と受信側の時計の差は 2 分まで。超えたものは診断ログに理由 `clock` で記録して捨てる。
- 委譲された鍵による署名は受け付けない。このアプリは委譲を発行せず、現在の委譲には用途の指定が無い。
- 署名が無い旧形式は受け付けない。旧バージョンとはフレンドの通信と一緒に聴くがつながらない。保存済みのフレンド、ペア鍵、招待リンクはそのまま使える。

## フレンドと招待のプロトコル (`src/offscreen/friend-protocol.ts`)

- 招待は `tcjb://friend/v1/<base64url(JSON)>` を貼り付けて使う。JSON は `v`、招待者の `did`、40 文字までの `name`、32 バイト乱数の base64url `secret`、作成の 7 日後を示す UNIX ミリ秒 `exp`、DID 署名 `sig` を持つ。招待者は `tc-jukebox/invite/v1`、`did`、`name`、`exp`、`SHA-256(secret)` の 16 進表記を改行で連結して署名する。リンクを作成した側は有効な招待ごとに待ち合わせルームをリースする。ルーム ID は `tcjb-inv-` に `SHA-256("tc-jukebox/invite/v1\n" + secret)` の 16 進表記の先頭 32 文字を続ける。
- リンクを貼り付けた側は署名の検証後に表示名と短縮 DID を見て申請を確定する。申請者は待ち合わせルームで `friend-req` を送る。受信側は署名を検証し、署名した DID に対する申請の HMAC-SHA256 を招待の秘密値で検証する。招待者はダッシュボードで承認または拒否する。自己申請は両側で拒否する。
- 招待ルームの申請は 4 KiB 以下、送信元ごとに 10 秒に 1 件まで受け付ける。新規申請のルーム全体の上限は 1 秒に 5 件。同じ送信元からの再送は、検証済みの申請と MAC・公開鍵が一致すれば新規申請の枠を消費しない。再送のたびに新しく署名し、受信側は毎回検証する。データ受信は処理中の 1 件を含め 256 件まで保持し、待機中のデータより利用者の操作と接続制御イベントを優先する。定期処理でもルームの参加状態と参加処理のタイムアウトを確認し、古いリースは解放して上限付きのバックオフで再取得する。
- 招待側は申請を承認待ちに入れた時点で、認証・暗号化した `friend-req-ack` (`state: "pending"`) を返す。申請側は受領応答まで 10〜20 秒の間隔で再送し、受領後は 60 秒ごとに承認または拒否の結果を確認する。
- `friend-ok` は承認者の表示名と 32 バイト乱数の `pairKey` を持つ。mistlib が中継する場合も申請元だけが `pairKey` を読めるよう、双方が署名付きメッセージで送った P-256 ECDH の公開鍵で共有鍵を導出し、`friend-ok` を AES-GCM で暗号化して宛先指定で送る。申請側は署名した DID とリンクに載った DID の一致を検証して保存する。拒否は同じ形で `friend-no` を送る。各招待は期限内に繰り返し使え、無効化はその待ち合わせルームのリースと未承認申請を解除する。
- ペアルームは `tcjb-f-` に、接頭辞 `tc-jukebox/pair/v1`、辞書順の 2 つの DID、`pairKey` を改行でつないでハッシュ化した 16 進表記の先頭 32 文字を続ける。最大 50 件を offscreen 起動時と追加時にリースする。保存済みの相手 DID が署名したメッセージだけを処理し、`friend-hello` を受けた送信元をオンラインとする。後続メッセージも 1 通ごとに署名を検証する。
- 相手が広告した版番号に対応するキャッシュが無ければ `lib-req` で要求し、`lib` で版番号と `{ track, liked, plays }` の配列を返す。送信は相手ごとに 30 秒に 1 回まで。低評価・フレンド非表示の曲を除き、`sanitizeTrack` を通った最大 500 曲を送る。ペアルーム内のメッセージは署名してから `pairKey` を使って AES-GCM で暗号化し、暗号文の JSON が UTF-8 の 64 KiB 上限に収まるようにする。フレンド用ワイヤ型の受信検証は GLOBAL と独立する。解除した側は関係とキャッシュを削除して `friend-bye` の送信を試みる。受信した側も同じデータを削除し、解除を表示する。
- 秘密鍵、招待の秘密値、ペア鍵は拡張機能オリジンの `localStorage` で管理する。公開情報と受信リストのスナップショットは background がダッシュボード用に保存する。GLOBAL との間で DID や表示名は共有しない。同じ transport ID で両方のルームに参加するため、認証済みフレンドは GLOBAL の匿名プロファイルと照合できる。曲のフレンド非表示フラグはフレンド用リストに適用する。GLOBAL には従来の匿名共有設定と好みプロファイルが適用される。

## 一緒に聴くのホスト権限 (`src/offscreen/listen-room.ts`)

- ホストは参加者ごとに、ルーム・引き継ぎ回数・参加者の DID に署名した `grant` を状態に載せる。次のホストはこれを `succession` に加える。受信側は招待リンクの DID から現在のホストまでの署名をすべて検証する。
- 参加者は、ホストが接続している間は他のホストの状態を無視する。`handover` 付きの `leave` を受けるか 15 秒以上切断した場合だけ、接続中で `grant` を持つ DID が最小の参加者がホストになる。3 人以上の部屋の切断では過半数の参加者が必要。
- 分断後にホスト同士が出会った場合、参加者がいるホストは譲らない。15 秒以上孤立したホストは、他の参加者が従っているホストに譲る。どちらにも参加者がいなければ、引き継ぎ回数が少ない側、同じなら DID が小さい側が残る。
- `leave`、`ping`、`pong` を含むすべてのメッセージに署名する。ホストの操作はホストの DID、参加者の操作は参加者の DID の署名でだけ受け付ける。`grant` は `join` に `host` を付けた参加者にだけ発行する。フレンドへの `listen-invite` はペアルームで暗号化し、送信者の認証済み DID をホストとして扱う。

## 拡張機能内メッセージ (src/shared/messages.ts)

### overlay ⇄ background (Port 名 `"overlay"`)

- bg → overlay は再生状態、サイト・タブの非表示状態、`overlayUi`、音楽サイトの曲情報を接続直後と変化時に送る。`siteHidden` は接続元タブのホスト名が `settings.overlayHiddenSites` に含まれるかを示す。タブの状態と `page` は接続元に対応する値を使う。
- overlay → bg の再生操作は `{ type: "cmd", cmd: "toggle" | "next" | "prev" | "like" | "seek", value?: number }`。ダッシュボードを開く操作は `{ type: "open-dashboard" }`、YouTube 視聴ページの動画追加は `{ type: "add-current" }`。
- `{ type: "add-page", liked?: boolean }` は、送信元タブの保持中の曲を手動追加する。`liked` を指定した場合は、その値をいいねの状態として適用する。`trackKeys` または Spotify ID が一致する既存曲へまとめ、新規曲の `source` はサイト名とする。YouTube / YouTube Music の視聴ページ (タブの最新 URL に動画 ID がある場合) の曲は `youtubeId` と `yt:<videoId>` の ID を持ち、プレイリストへの追加も同じ曲情報を使う。一致した既存曲に `youtubeId` がなければ補う (AI 曲は除く)。追加後は通常のメタ情報補完と推薦再計算へ進む。手動操作は 30 秒の自動取り込みカウントから独立し、再生回数を増やさない。
- `{ type: "add-page-url" }` は `sender.tab` で送信元を確認し、そのタブの最新 URL を `parseSpotifyUrl` で検証してから既存の公開 embed 取り込みを使う。HTTPS の `open.spotify.com` の曲・アルバム・プレイリスト URL と `/intl-xx/` 付き URL が対象で、最大 100 曲。
- 追加操作の結果は `{ type: "overlay-result", ok: true }` または `{ type: "overlay-result", ok: false, error: string }` で返す。
- ミニプレーヤーの「×」は `{ type: "overlay-hide", scope: "tab" }` を即座に送り、そのタブだけを非表示にする。「元に戻す」は `{ type: "overlay-unhide", scope: "tab" }` を送る。サイト単位・全体の表示設定はポップアップやダッシュボードで変更する。
- 結果は `{ type: "overlay-visibility-result", request, scope: "tab", ok: true, changed }` または `{ type: "overlay-visibility-result", request, scope: "tab", ok: false, error }` で返す。操作したタブに 4 秒間の取り消しを表示する。
- background は `chrome.storage.session` の `overlayTabs` に、tabId をキーとして `{ overlayUi?, hidden }` を保存する。位置・最小化の変更は、そのタブの overlay にだけ送る。「このタブで閉じる」の `hidden` は再読み込み・ページ移動・SPA 遷移・service worker の再起動後も保持し、元に戻す操作やポップアップから解除する。`chrome.tabs.onRemoved` で該当タブのエントリーを削除する。
- ドラッグ・最小化の確定時は、そのタブの session 状態と local の `overlayUiDefault` を更新する。状態のないタブは `overlayUiDefault` から初期化する。既存の他タブの状態には反映しない。旧 local の `overlayUi` は `overlayUiDefault` に移行する。画面内への位置補正は content script が端から 12px を基準に行う。

```ts
interface OverlayState {
  type: "state";
  state: PlayerView;
  siteHidden: boolean;
  tabHidden?: boolean;
  isPlayerTab?: boolean;
  overlayUi?: OverlayUi;
  page?: {
    site: string; // Spotify などの表示名
    title: string;
    artist: string;
    artwork?: string;
    playing: boolean;
    inLibrary: boolean;
    liked: boolean;
  };
}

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

TC Jukebox が停止中で `page` があれば、メイン欄にサイト名付きの曲プレビューを表示する。TC Jukebox の再生中はヘッダー下の 1 行に表示し、どちらにも追加といいねの操作を付ける。追加済み表示とハートは `inLibrary` と `liked` に従う。画像の読込失敗時はプレースホルダーへ戻し、外部の文字列は `textContent` で表示する。Spotify ページの追加ボタンは SPA の URL 変化にも追従する。`isPlayerTab` のタブは非表示にする。

### youtube ⇄ background (Port 名 `"yt"`)
- yt → bg: `{ type: "yt-state", videoId, currentTime, duration, paused, ended, playing, ad }` (1 秒ごと + play/pause/ended イベント時)
- yt → bg: `{ type: "yt-ended", videoId }`、`{ type: "yt-blocked" }` (play() が NotAllowedError)
- bg → yt: `yt-observe` で再生タブを指定し、`yt-cmd` で再生・一時停止・シーク・音量を制御する。
- `youtube.js` は background が指定した「再生タブ」の再生制御に使う。通常の YouTube タブでは、手動追加時に oEmbed から動画メタデータを取得し、同意済みの自動取り込みでは Media Session のアルバム名または `- Topic` のアーティスト名を音楽動画の手がかりにする。再生タブは自動取り込み対象から除外する。

### nowplaying → background (`chrome.runtime.sendMessage`)

- `content/nowplaying.ts` を対象の音楽サイトと YouTube に注入する。現在版の `consent.autoImport` が有効な間だけ Media Session の曲名・アーティスト・アルバム・再生状態を 1 秒ごとに読む。
- 曲情報・再生状態が変わったときだけ、最短 1 秒間隔で `{ type: "np-state", title, artist, album?, playing }` を送る。曲情報が消えたら `{ type: "np-state", cleared: true }` を送る。応答は `{ accepted: boolean }`。
- 同じ曲を累計 30 秒再生すると `{ type: "np-listened", eventId, title, artist, album? }` を 1 回送る。曲変更時にカウンターをリセットする。文字数上限は両メッセージで共通し、title は 200、artist は 120、album は 200。
- background は `consent.autoImport` が有効な場合に両メッセージを処理し、`sender.id === chrome.runtime.id` と送信元 URL の HTTPS ホスト完全一致を検査する。対象は `www.youtube.com`、`open.spotify.com`、`music.youtube.com`、`music.apple.com`、`soundcloud.com`、`music.amazon.co.jp`、`music.amazon.com`。対象ホストへの `host_permissions` は送信元の検証にも使う。
- `np-state` はタブごとの最新状態をメモリと `chrome.storage.session` に保持する。`cleared`、タブの終了、対象ホスト外への移動で削除する。ライブラリの一致状態といいねを合わせて `OverlayState.page` を作る。通常の YouTube では音楽判定を満たさない動画も表示・手動操作に利用できるが、`np-listened` はコンテンツ側・background 側ともに従来の音楽判定を必須とする。ページの状態から自動取り込み・聴取記録は行わない。
- `trackKeys` の正規化された曲名・アーティストキー、YouTube ID、Spotify ID で既存曲を探す。一致時は `plays` と `lastPlayedAt` を更新する。新規時は liked=false、plays=1、shared=settings.shareByDefault として追加し、`source` にサイト名を保存する。推薦再計算と publish は既存の更新経路を使う。

### background ⇄ offscreen (`chrome.runtime.sendMessage`、`target` で宛先を区別)
- bg → off: `{ target: "offscreen", type: "publish", nodeId, global, profile, rev, tracks, globalAiSongs?, aiRoomId? }`。GLOBAL の曲と好みを渡すのは `share` の場合。
- off → bg: `{ target: "background", type: "net-status", status }`、`"peer-hello"` {id, profile, rev, count}、`"peer-list"` {id, rev, tracks}、`"peer-aoi"` {id, nearby}、`"peer-left"` {id}、`"offscreen-ready"`、`"offscreen-identity"` {did}
- bg → off: `"ai-request"` {nodeId, roomId, messages, model?}。応答は `{ ok: true, content }` または定型エラー付きの `{ ok: false, error }`。
- off → bg: `"ai-providers"` {roomId, roomStatus, providers: {peerId, models}[]}。background は設定中のルームの情報だけを保存する。
- background から offscreen へは `friend-command` (招待、プレビュー、申請、承認、拒否、解除)、`friend-publish` (共有用の曲と版番号)、`friend-clear` を送る。offscreen から background へは `friend-state` (フレンド・招待・申請・解除・受信曲の表示用スナップショット) と `friend-status` (初期化の状態) を送る。初期化に失敗するとフレンド接続を停止し、5 秒から最大 5 分のバックオフで再試行する。作成・貼り付けした招待リンクはダッシュボードと offscreen が共有するオリジンの一時キーを通し、拡張機能内メッセージには参照 ID を載せる。

### dashboard → background (`chrome.runtime.sendMessage`、`target: "background"`)
`library-add` / `library-update` / `library-remove` / `play` {source, index | trackId} / `settings-update` / `overlay-hide`・`overlay-unhide` {scope: "site", host} / `spotify-connect` / `spotify-disconnect` / `spotify-import` / `enrich` / `clear-data`。
dashboard は表示用に chrome.storage.local を直接読み、`chrome.storage.onChanged` で再描画する (書き込みは background だけ)。
設定の保存はポップアップと共通の `settings-update` を使う。サイト別の非表示と再表示はホスト名を指定し、ポップアップと同じ `settings.overlayHiddenSites` を更新する。
`ai-tag-now` はタグ付けキューを起動する。`ai-probe-mistl` は利用者が「この端末の mistl を検出」を押して送信内容を確認した後に送信し、固定のループバック先でモデル一覧を確認する。`ai-models` {baseUrl, apiKey?} は選択した API の一覧を取得する。モデル取得の成功時は `{ ok: true, models }` を返す。モデル取得と offscreen のテキスト AI 応答の失敗時は、既知の `MistaiError.code` と定型文を返す。受け手はコードからエラーを再構成し、`formatMistaiError` と `MESSAGES_JA` で表示文を取得する。

`friend-create-invite` / `friend-preview-invite` / `friend-request` / `friend-revoke-invite` / `friend-approve` / `friend-reject` / `friend-remove` / `friend-play` はフレンドタブで使う。`library-update` の `friendHidden` はフレンド向けの掲載を制御する。

### popup → background とキーボード操作

- `action.default_popup` は `popup.html`。幅 384px を基本に表示領域へ収まる Preact UI に現在の曲、再生操作、ダッシュボードとサイドパネルへの入口、クイック設定を置く。ポップアップを持つ action では `action.onClicked` が発火しないため、メニュー内の操作から遷移する。[Chrome の Action API](https://developer.chrome.com/docs/extensions/reference/api/action)
- ポップアップは `activeTab` 権限で `chrome.tabs.query({ active: true, currentWindow: true })` の URL を取得し、HTTP(S) のホスト名を表示する。取得できないページではタブ・サイトに対応する表示設定を無効化して理由を示す。権限はアイコンの操作による一時的なアクセスに使う。マニフェストの権限は `activeTab` を追加し、`tabs` を含めない。[Chrome の activeTab 権限](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab)
- `popup-state` は現在の再生・設定・対象タブの状態を取得し、`popup-overlay` はタブ・サイトの表示を変更する。サイト単位の変更では、ポップアップに表示したホスト名と現在のホスト名の一致を background が確認する。`player-command` は既存の再生コマンドを呼び出し、`play` はおすすめミックスを開始する。`open-dashboard` は既存の再利用処理を使う。background は拡張機能のポップアップからの要求を検証する。
- 共有設定は dashboard と同じ `settings-update` で保存し、ストレージの変更通知で両方の画面に反映する。AI タグ付けのスイッチは `settings.aiTaggingEnabled` を使い、AI の接続設定を保持する。再生方法は `settings.playbackTarget` で選択する。サイドパネルはユーザーのクリックから `chrome.sidePanel.open` を呼ぶ。
- 外部の曲名・アーティスト・サイト名はテキストとして描画する。ボタンとトグルはキーボード操作とフォーカス表示に対応し、動きは `prefers-reduced-motion` に従う。
- `chrome.commands.onCommand` は `playback-toggle`、`playback-next`、`playback-prev` を既存のプレーヤーへ送り、`toggle-overlay` でアクティブなタブの非表示を切り替える。既定は順に `Alt+Shift+P`、`Alt+Shift+.`、`Alt+Shift+,`、`Alt+Shift+M` (`Alt+Shift+N` は Chrome の分割表示と重なるため避けた)。`chrome://extensions/shortcuts` で変更でき、メディアキーの利用とグローバル適用による他アプリとの競合は README で案内する。[Chrome の Commands API](https://developer.chrome.com/docs/extensions/reference/api/commands)

## 再生 (background/player.ts)

- キューの種類: `mix` (既定。ライブラリのいいね曲 2 曲ごとにおすすめ 1 曲を挟む)、`library`、`recommendations`。
- `player.ts` がキューと `PlayerView` を管理する。再生先はサイドパネルの `embed` と YouTube 視聴タブの `tab`。`settings.playbackTarget` は `"tab" | "panel"` で既定は `"tab"`。ミニプレーヤー、ポップアップ、ダッシュボードで同じ設定を使い、開いているサイドパネルを優先する。ミニプレーヤーは再生と音量などを操作するリモコンとして動く。
- YouTube プレーヤータブは最大 1 つを所有し、次の曲は同じタブ内で移動する。`navigate()` で所有タブがなければ、background の `selectedPage()` と同じ基準（操作元のページを優先し、それ以外では再生中、次いで直近に再生開始したページ）で代表ページを選ぶ。代表が `site: "YouTube"` で、`chrome.tabs.get()` の現在／遷移先 URL が `https://www.youtube.com` の場合だけ採用する。操作元と同じタブでもよい。YouTube Music や他サイト、消失したタブは採用せず、`active: false`、`pinned: true` で新規作成する。
- 採用したタブは URL のみを更新し、固定状態・アクティブ状態を変えない。`playerTabAdopted` をタブ ID と共に `chrome.storage.session` に保存し、ワーカー再起動後やタブ置換後も区別する（旧セッションは拡張が作成したタブとして復元）。再生先を切り替えるなどで停止するときは採用タブを閉じず、一時停止を確認して所有権を解除する。位置と再生先は `chrome.storage.session`、キューは `chrome.storage.local` に保存する。
- 所有タブでユーザーが別動画へ移動すると `releaseTab()` で管理を解除し、通常のページ再生の再報告を要求する。次の拡張の再生でそのタブも代表ページなら再採用できる。採用後は `pagePlaybackByTab` と一時サムネイルを消去し、全ミニプレーヤー・ポップアップを更新する。自タブは `isPlayerTab` として拡張の曲を表示する。拡張の URL 更新前に発生した古い通知は、`tabUpdated()` が現在／遷移先 URL を再確認することで誤った解放を防ぐ。
- 音量とミュートは `chrome.storage.local` の `settings.volume` と `settings.muted` に保存する。初期値は 80 と false。ミニプレーヤー、サイドパネル、ポップアップは `PlayerView` で同じ値を受け取り、`volume` と `mute` を送る。音量コマンドは 0〜100 の有限値を受け付ける。ショートカットは同じ設定を 5 刻みで更新する。
- 埋め込み出力のロード時に音量とミュートを渡し、プレーヤーの準備完了と曲の切り替え時に `setVolume` と `mute` または `unMute` を送る。埋め込みの `infoDelivery` は送信直後と曲の切り替え中を除いて取り込み、現在の出力と世代を照合して保存する。埋め込みから受け取った変更は操作画面に配信する。視聴タブでは所有する Port に設定を送り、`youtube.ts` が接続時と再生開始時に `video.volume` と `video.muted` を適用する。
- `player.html` は `player-panel` ポートで background と接続する。`panel/embed.ts` は `shared/yt-embed.ts` と `postMessage` を使い、公式 iframe に再生コマンドを送り、イベントを受信する。iframe のオリジンとウィンドウを検証し、曲が替わっても同じ iframe に `loadVideoById` を送る。拡張機能のスクリプトはビルドに同梱する。
- 埋め込みプレーヤーは表示領域を 200 × 200 CSS ピクセル以上に保ち、YouTube の公式コントロールを表示する。`sidePanel` 権限でパネルを開く。`declarativeNetRequestWithHostAccess` と `www.youtube-nocookie.com` のホスト権限で、拡張機能 ID を `initiatorDomains` に指定した動的ルールを登録する。`www.youtube-nocookie.com` と `www.youtube.com` の HTTPS `/embed/` への `sub_frame` にだけ、アプリの公開リポジトリ URL を `Referer` として設定する。 [YouTube の埋め込みプレーヤー要件](https://developers.google.com/youtube/terms/required-minimum-functionality)
- 裏の YouTube タブは閲覧ページから独立して開き、サイドパネルの iframe も閲覧ページの子孫に置かれない。どちらも閲覧中サイトのオリジンを YouTube に伝えない。ミニプレーヤーからは拡張機能の Port と runtime メッセージで background に操作を送る。
- 新しく作ったプレーヤータブでは、再生要求から 2.5 秒たっても `youtube.js` の再生報告がない場合に限り、最初の 1 回だけタブをアクティブにする。再生開始を確認したら、ミニプレーヤーの `sender.tab.id`、またはポップアップ操作時のアクティブタブに戻す。確認できない場合も元のタブへ戻し、`needsGesture` を表示する。採用タブは初回の自動前面化を行わず、通常の 5 秒の再生確認期限までは `preparing` を表示し、開始できなければ `needsGesture` に切り替える。
- ミニプレーヤーとポップアップの「プレーヤーのタブを開く」は所有する YouTube タブを前面にする。タブの作成・更新・削除には既存の API を使い、`tabs` 権限は要求しない。
- サイドパネルで YouTube 側の埋め込み不可エラーが発生したら、YouTube 視聴タブで再生する。動画 ID がない曲を選ぶと、プレーヤーに YouTube 動画のリンクを貼り付ける案内を表示する。
- 視聴タブの `yt-ended`、埋め込みの終了、offscreen のローカル音声の終了を background で処理する。再生完了の記録後、スリープタイマーの停止を優先し、リピート設定に従って同じ曲・次の曲・キュー先頭への移動、または停止を選ぶ。再生位置 80% 未満で「次へ」ならスキップを加算する。「前へ」は 5 秒以上再生済みなら頭出しする。
- おすすめ曲を最後まで再生したら、ライブラリに追加 (plays=1, liked=false)。shared は、フレンドのライブラリ (今のフレンドの分) か GLOBAL のおすすめにある曲なら false、それ以外は settings.shareByDefault (`defaultShared`)。いいねでの新規追加とダッシュボードのカードからの追加も同じ判定を使う。既存の曲の shared は書き換えない。
  - 判定に使うのは、完走やいいねの時点で受信済みのデータ (今のフレンドのライブラリ、おすすめ、このセッションで一緒に聴くから受け取った曲) だけ。
  - 照合は `trackKeys` なので、ID が違ってもタイトルとアーティストが一致すれば受信済みとみなす。
  - 一緒に聴くでは、追従中に source が "friend" の曲と、ホストが受け入れたメンバーの提案曲を受信済みとする (後者はセッション内の集合で覚える)。
- 自動再生がブロックされ、一時的なタブ表示でも再生できなければ `needsGesture=true` とする。「▶ 再生」の案内とプレーヤータブを開く操作を表示する。

### キューの編集と再生設定

- キューの読み取り・挿入・削除・移動・消去を background が受け付ける。送信元と入力を検証し、現在の項目とインデックスの整合性を保つ。500 曲を上限とし、同じ曲の複数回の挿入を許す。GLOBAL の AI 試聴は独立した試聴経路で扱う。
- 詳細なキューはサイドパネルとダッシュボードのキュー画面で使う。ミニプレーヤーは `PlayerView` の再生状態とキューの概要で操作を表示する。
- リピートとシャッフルの設定は `chrome.storage.local` に保存する。シャッフル中のキューでは元の順序を保持し、同一曲が複数ある場合も項目ごとに順序を復元する。
- スリープタイマーは background が管理し、`chrome.alarms` とセッションストレージで service worker の再起動をまたいで復元する。期限や曲の終了に達したら現在の再生先を一時停止する。[Chrome の Alarms API](https://developer.chrome.com/docs/extensions/reference/api/alarms)
- ページ内ショートカットはダッシュボードとサイドパネルで使う。編集可能な要素にフォーカスしているときや `Alt`・`Ctrl`・`Meta` を伴うキー入力は処理対象外とする。

### 再生中の画面と歌詞

- ダッシュボードの「再生中」は `PlayerView` を使い、アートワーク、再生とシーク、次の曲、似た曲を表示する。歌詞の表示はダッシュボードとサイドパネルで共有する。同期歌詞は LRC の時刻タグ・複数タグ・オフセットを解析し、現在行の強調・スクロールとシークに使う。
- 歌詞は既定でオフ。確認ダイアログから LRCLIB の任意ホスト権限を要求する。background は有効な同意と権限を確認し、現在の曲の曲名・アーティスト名・アルバム名・長さだけで `/api/get` を呼ぶ。見つからない場合に `/api/search` を使い、曲の長さの差が 2 秒以内の候補を選ぶ。AI 曲・GLOBAL の試聴は対象外。
- 取得は同時に 1 件、リクエスト間隔は最短 1 秒。取得結果は端末内の `chrome.storage.local` に最大 200 曲・30 日間キャッシュする。同意とキャッシュは保管庫同期の対象外で、データの消去時に削除する。取り込み・補完で取得済みのアルバム名も端末内の曲情報に保持し、既存の P2P と保管庫の送信項目に追加しない。

## Spotify (src/shared/spotify.ts)

アカウント連携は「詳細: Spotify アカウント連携 (任意)」内で設定する。通常の URL 取り込み・自動取り込み・メタ情報補完は登録不要。
- 認可: Authorization Code + PKCE を `chrome.identity.launchWebAuthFlow` で実行。redirect URI は `chrome.identity.getRedirectURL("spotify")` (設定画面に表示して Spotify Dashboard に登録してもらう)。scope: `user-top-read`。
- `importTopTracks`: `/v1/me/top/tracks?limit=50` をいいね曲としてライブラリへ追加し、メタ情報補完に回す。
- audio-features API は新規アプリで使えないため使わない。

### ビルドフラグ (`TCJB_SPOTIFY`)

`scripts/build.mjs` と `scripts/spotify-flag.mjs` が環境変数 `TCJB_SPOTIFY` (`on` / `off`、`1` / `0`、`true` / `false`) を読む。未設定または空は `off` で、不正な値はビルド失敗。`off` の `dist/manifest.json` は権限 `identity`、`api.spotify.com`・`accounts.spotify.com`・`open.spotify.com` のホスト権限、content_scripts の `open.spotify.com` を持たず、`TCJB_SPOTIFY_CLIENT_ID` があっても Client ID を埋め込まない。設定の「連携」タブは Spotify の項目を隠し、background は `spotify-connect` / `spotify-import` / トークン更新 / Spotify URL の取り込み / ミニプレーヤーの Spotify ページ取り込みを `errSpotifyDisabled` で拒否する。Spotify URL は未対応サイトとして扱い、以前のビルドで保存したトークンは起動時に破棄する。`public/manifest.json` は連携ありの元のマニフェストで、`on` では従来と同じ動作になる。`scripts/release-check.mjs` はビルドの種類を表示し、`off` で Spotify のホスト・content_scripts の一致・`identity` が残る場合や Client ID が埋め込まれている場合に失敗する。

### Spotify 由来の曲の扱い

`src/shared/spotify-metadata.ts` の `hasRestrictedSpotifyMetadata` が、`sp:` の曲 ID、Spotify ID、`sp:` の別名キー、取り込み元「Spotify」のいずれかを持つ行を Spotify 由来と判定する。AI タグ付け・AI での名前の照会・AI 曲の好みのプロンプト、共有候補の選定 (GLOBAL)、`friendShare` が、この判定の行を除外する。あとから YouTube のリンクを追加して統合しても、曲名・アーティスト・タグに Spotify の値が残るため除外は解けない。一緒に聴くは `sp:` または `spotifyId` を持つ曲の再生中は何も報告しない。判定の印は別名キーの上限処理と保管庫のバックアップ・復元でも保たれる。

### Spotify URL の登録不要取り込み

`open.spotify.com/track/<id>`、`album/<id>`、`playlist/<id>` と `/intl-ja/` などの国コード付き URL を受け付ける。`/embed/<type>/<id>` を取得し、`__NEXT_DATA__` script の JSON から entity または trackList を読む。曲名、artists または subtitle、長さ、`spotify:track:<id>` を Track に変換する。アルバム・プレイリストは最大 100 曲。構造変更時は日本語エラーを返す。JSON のパーサは DOM 書き込みを行わない純粋関数にする。

## 登録不要のメタ情報補完 (src/shared/metadata.ts)

1. 手動で追加した曲、同意後に自動取り込みした曲、「情報を補完」を押した曲に端末内の `metadataPermission` を記録する。起動時、追加時、1 分ごとの chrome.alarms では許可のある曲の未完了処理を再開する。以前からある曲は「情報を補完」で送り先を確認してから補完する。自動取り込みをオフにすると、自動取り込みに基づく補完許可も取り消す。
2. YouTube タイトルの典型的な装飾やチャンネルの Topic / VEVO / Official / 公式を整理し、アーティスト名と曲名を抽出する。iTunes Search API (`country=JP`, entity=song, limit=5) の候補を正規化した曲名とアーティストで照合する。信頼できる一致から正式表記、長さ、ジャンルを補う。
3. MusicBrainz の artist 検索でタグを取得し、count の高いタグを最大 6 件、既存タグとジャンルに `normalizeTags` で合成する。iTunes の一致がない場合もタグ補完を行う。
4. 成功・一致なしは `metaCheckedAt` を保存する。ネットワークや 503 の失敗では取得済みの情報を反映し、未完了の取得先を次回再試行する。iTunes は 3.5 秒、MusicBrainz は 1.2 秒の呼び出し間隔を保つ直列キューを使う。時計とスリープはテストで注入できる。

検索結果を `metaCache` に保存する。キーは正規化済みの `ta:<artist>|<title>`、TTL は 30 日、上限は 500 件の LRU。曲名・アーティスト名は iTunes Search API へ、アーティスト名は MusicBrainz へ送る。再生時間の計測と取り込み元の記録はローカルで行う。

## フレンドミックス

- `background/mixes.ts` は自分のライブラリと選ばれたフレンドの受信キャッシュを使う。`shared/mix-selection.ts` は低評価を除き、`trackKeys` や既存の別名キーがつながる曲を統合する。候補ごとに持ち主といいねしたメンバーを持ち、いいね・再生数・重なりで優先順位を付けて最大 200 曲を残す。
- 端末内の選曲は `tasteProfile` と曲ベクトルの cosine にいいね加点を足し、累計満足度が低いメンバーを優先する。共有曲は持ち主の一人に割り当て直せるため、同じ曲を二重に数えずに持ち込み曲数を調整する。選曲後は `trackPosition` の 3 次元座標の最近傍をたどり、曲の内訳が許す限り同じアーティストの連続を避ける。
- AI 有効時はタグ付けと同じ直列キュー、送信枠、タイムアウトで選曲案を取得する。送信内容は候補番号と曲名・アーティスト・タグ・持ち主の表示名、メンバーごとの上位タグ。ミックスと AI 作曲の好みタグは別名を正規名に寄せ、曲ごとに重複を除き、未知タグの表記を保つ。応答の番号が範囲外、重複、指定数超過、または JSON が不正な場合は端末内で選曲する。有効な短い順序は保持し、残りを端末内で選ぶ。AI の名前・説明には制御文字除去と 40・120 文字の上限を適用する。
- `mix:<id>` は保存順の曲スナップショットをプレーヤーに読み込む。フレンド解除後も保存順と曲を保持し、解除されたメンバーが一覧に表示される。作成・変更・削除はローカル保存に適用する。

## ホームとライブラリの表示

ダッシュボードは同意が未完了の場合に「はじめに」、同意後は「ホーム」を初期表示する。`dashboard/home-shelves.ts` はライブラリの追加日時、再生回数、いいねと、保存済みのミックス・通常とスマートのプレイリスト・自作の AI 曲から棚を組み立てる。各棚は最大 10 件を目安にし、空の棚を省く。再生とキュー操作は既存の background メッセージを使う。

`dashboard/library-view.ts` と `dashboard/library-browser.tsx` は Unicode NFKC、英字の小文字化、カタカナからひらがなへの変換を用い、曲名・アーティスト・元のタグ表記の部分一致を調べる。タグの絞り込みでは曲タグと選択条件の全体を正規名に解決し、完全一致で比較する。検索用に正規化した元表記の完全一致も使う。表示と保存済みの選択条件には元の表記を使う。入力は約 100ms 遅延し、検索・並べ替え・絞り込みの計算をメモ化する。タグは AND、出どころは OR、分類間は AND で組み合わせる。表示は段階的に増やし、検索結果全件の DOM を同時に作らない。表示条件は `sessionStorage` の `tc-jukebox.library-view.v1` に保存する。「絞り込みを解除」は検索語と絞り込みだけを解除する。

`core/similar.ts` の `similarTracks` は既存の `trackVector` とコサイン類似度からライブラリと現在のおすすめを比較する。プロバイダー ID や曲名・アーティストの照合キーで基準曲自身と重複候補を除き、正の類似度の降順、同点は ID 順で最大 30 曲を返す。`dashboard/similar-tracks.tsx` は曲情報の取得や外部 API 呼び出しを行わず、再生とキュー操作を既存経路に渡す。

## ローカルプレイリスト

`playlists` は `{ items: Record<string, Playlist>, deleted: Record<string, number>, prunedBefore: number }`。各 `Playlist` は `{ id, name, description?, tracks: Track[], createdAt, updatedAt, visibility?: "private" }`。ID は UUID、時刻は Unix ミリ秒。曲順は `tracks` の配列順で、各要素は作成・追加時の曲情報を保持する。上限は 200 件、各 500 曲、名前 80 文字、説明 300 文字。曲の追加は `trackKeys` とライブラリの `aliasKeys` で同一性を確認し、重複を含む要求は変更せずにエラーを返す。YouTube / Spotify 曲の ID は `sanitizeTrack`、外部曲の `ext:` ID は自動取り込みの `toListenedTrack` の生成規則で照合する。

background が更新を直列化し、更新時刻は前回より進める。削除では `items` からレコードを除き、`deleted[id]` に墓標時刻を記録する。墓標は 90 日で失効し、worker 起動時・更新時・既存の定期アラームで掃除する。期限切れの墓標を実際に掃除した時は、掃除時刻の 90 日前に 1 ミリ秒を足した値まで `prunedBefore` を進める。旧形式で境界が無い場合は 0 とする。復元は返却したスナップショットと墓標時刻が必要で、同じ ID を復元して `updatedAt` を墓標より進める。

mistvault 同期では `mergePlaylists(local, remote)` を使う。手元の `items` に無く、`updatedAt < local.prunedBefore` の受信項目を除外する。同じ ID では時刻が新しいものを採用し、同時刻なら墓標を優先する。同時刻の項目同士はキー順を正規化した JSON の辞書順で決める。結果は両方の境界の最大値を保持する。

| メッセージ (`target: "background"`) | ペイロード |
|---|---|
| `playlist-create` | `name`、初期曲 `tracks?` |
| `playlist-update` | `id`、`name?`、`description?`。少なくとも片方を指定 |
| `playlist-delete` / `playlist-restore` | 削除は `id`、復元は `playlist` と `deletedAt` |
| `playlist-add` / `playlist-remove` | `id` と `tracks`、または `id` と `index` |
| `playlist-reorder` | `id`、移動前の `from`、移動後の `to` |
| `playlist-duplicate` / `playlist-save-mix` | `id`、または `mixId` |
| `playlist-list` | `track?`、またはミニプレーヤーの `page: true` と `trackId` |
| `playlist-add-page` / `playlist-create-page` | ミニプレーヤーの `trackId` と、追加は `id`、作成は `name` |
| `play` | `source: "playlist:<id>"`、開始位置 `index?` または `trackId?`、シャッフルは `shuffle: true` |

添字は 0 始まり。操作成功は `{ ok: true, id }`、削除では取り消し用の `deletedAt` と `playlist` も返す。一覧成功は `{ ok: true, playlists: { id, name, containsTrack }[] }`、失敗は `{ ok: false, error }`。各プレーヤーの一覧・追加・作成要求を受け付け、ページ曲は送信元タブと曲 ID を照合する。

`playlist:<id>` は現在の再生先にスナップショットのキューを渡す。プレーヤーに再生元の名前を配信し、曲の編集はプレイリストとキューに同時に保存する。削除された再生中の曲は、変更前のキューで最初に残っている後続曲の直前に保持する。後続曲が全て消えた場合は末尾に保持する。シャッフル中の追加・削除は残った曲の再生順を保ち、明示的な並べ替えは新しい曲順を適用する。プレイリスト自体を削除した場合はキューと再生位置を保持し、名前の表示を解除する。

### スマートプレイリスト

`shared/smart-playlists.ts` は `{ id, name, definition, createdAt, updatedAt, visibility: "private" }` を `smartPlaylistsV1` に保存する。`definition` は `mode: "and" | "or"`、`rules`、`sort`、`limit` を持ち、曲の配列は評価時に現在のライブラリから計算する。通常の `playlists` は既存形式を維持する。

条件は `tag`、`tagNot`、`liked`、`excludeDisliked`、`playsMin`、`playsMax`、`addedWithinDays`、`source`、`title`、`artist`。タグ条件は曲タグと条件の全体を語彙で解決し、検索と同じ全角・大小・かなの正規化を適用する。比較した文字列に日本語が残る場合は完全一致、それ以外は従来の文字列の部分一致を使う。例えば `lofi` は `lo-fi` に一致し、`rock` は `post rock` にも一致する。条件の文字列は元の表記で保存する。並び順は追加日と再生回数の昇順・降順、およびプレイリスト ID と曲 ID のハッシュによる再現可能なランダム順を扱う。

`background/smart-playlists.ts` が作成・編集・削除・取り消しを直列化し、`shared/smart-playlist-validation.ts` で型と範囲を検証する。条件は 1〜20 件、名前は 80 文字、文字条件は 200 文字、再生回数は 0〜1,000,000,000、日数は 0〜36,500、最大曲数は 1〜500、保存件数は 200 件まで。公開範囲は `private` を検証する。`smart-playlist-create` と `smart-playlist-update` は名前と条件、更新には ID、`smart-playlist-delete` は ID、`smart-playlist-restore` は削除時のレコードと `deletedAt` を受け取る。

ストアは通常のプレイリストと同じ `items`、`deleted`、`prunedBefore` を持ち、競合解決・削除優先・90 日の墓標整理・取り消しの規則を共有する。

保管庫では専用アプリ `tc-jukebox-smart-v1`、スキーマ `tc-jukebox-smart/v1` を使う。既存の保管庫の有効状態、秘密コードと設定を共有し、通常の `tc-jukebox/v1` スナップショットは既存形式を維持する。旧版との同期でも通常のプレイリストとスマート条件を別のアプリとして保持する。フレンドと GLOBAL への公開経路にはスマートプレイリストを含めない。

## 暗号化バックアップと端末間同期

- `@tik-choco/mistvault@0.4.0` のコントローラは offscreen document に置き、既定はオフ。background が `chrome.storage.local` のスナップショット取得、適用、変更通知をメッセージで処理する。常時非表示の offscreen 文書でも継続するため `poll: { whenHidden: true }` を指定し、ローカル変更の通知ポートと 60 秒ごとの同期確認は同期が有効な間だけ動作する。スナップショットの取得後にローカルで変わったレコードを background のリビジョン照合で保護する。設定画面 (ダッシュボード) と offscreen の操作・状態購読は `exposeVaultController` と `connectVaultController` を用いて同一オリジンの `BroadcastChannel` (`tc-jukebox-vault-secret`) で直接結び、service worker を経由しない。
- `tc-jukebox/v1` はライブラリ (評価、再生とスキップ回数、共有、フレンド非表示、追加日時、別名キーを含む)、プレイリスト、曲のスナップショット付きミックス、ミニプレーヤーの表示・開発者向け表示の設定に限定する。ミックスは参加メンバーの公開識別子を参照として持つ。受信 JSON は型、サイズ、曲、ID、時刻を検証してから適用する。
- DID の秘密鍵、フレンドのペア鍵と招待の秘密値、AI キーや接続設定、Spotify のトークン、キャッシュ、ピア情報、表示名、音量、ミニプレーヤーの位置、保管庫のコードはバックアップ対象外。mistvault はコードとルーム設定を拡張機能オリジンの `localStorage` に保存する。設定操作とコードの取り込み・表示はすべて同一拡張オリジン内の文書（ダッシュボード等）と offscreen 間の `BroadcastChannel` 上で扱い、service worker・background・ログ・`chrome.storage` に渡さない。
- ライブラリは `trackKeys` の主キーごとの `updatedAt` と `libraryDeleted` の削除時刻を比較する。`updatedAt` はスナップショットに含む項目の変更時に進める。90 日を超えた墓標と、20,000 件を超えた分の最も古い墓標を整理すると `libraryPrunedBefore` が進む。同期時は手元に無く、境界より古い曲の復活を防ぐ。プレイリストとミックスも `items`、`deleted`、`prunedBefore` を持つ。同時刻では墓標、同時刻のレコード同士では正規化した JSON の辞書順を優先する。同期する設定も更新時刻で比較する。
- `createMistVaultTransport` はルームごとに mistseed の単一ノードの新しい共有ハンドルを受け取る。mistlib のノードストレージを使う `storageAdd` / `storageGet` が扱う本体は暗号化済み。mistl の「Storage → 分散保管庫」で設定画面に表示されたルームを登録する (`mistl escrow rooms add <room>`)。mistl の再起動と外部接続が必要。コードの所持者は保管庫を読み書きできるため、安全に保管する。 [mistl の分散保管庫の設定](https://github.com/tik-choco/mistl/blob/main/docs/escrow.md)
- 添付ファイルは拡張機能オリジンの IndexedDB `tc-jukebox-parts` に置く。`f:` と SHA-256 の 16 進表記を連結した ID を使い、書き込み時に内容と照合する。保管庫の `parts.list` はスナップショットの `aiSongs.items` から音声の添付 ID と実サイズを取得する。

## AI 接続とタスク設定

- ループバック HTTP の mistl を拡張機能から使うには v0.3.0-beta.17 以降が必要。AI 設定に表示する実際の `location.origin` (`chrome-extension://<ID>` または `moz-extension://<UUID>`) を `ai.api_allowed_origins` に完全一致で登録する。先に `mistl config get ai.api_allowed_origins` で現状を読み、残す値と拡張機能オリジンを合わせて `mistl config set ai.api_allowed_origins '[...]'` を実行する。`set` は配列全体を置き換える。末尾の `/` は付けない。開発版の ID は `cchepdchomekhaciimneaklbbkkjcghi`、Chrome Web Store 版は別の ID となる。未許可のオリジンへの応答は 403。 [mistl の拡張機能オリジンの設定](https://github.com/tik-choco/mistl/blob/develop/docs/ai-config.md#browser-extensions)
- `chrome.storage.local` の `settings.ai` が mistai の `SharedLlmConfigV1`、`settings.aiLocal` が `LlmLocalSettings`。MV3 の service worker が直接読めるストレージに正本を置く。background は旧 `mode` を起動時に一度だけ変換する。旧 HTTP は接続と既定モデル、旧 room は `mist-network://` 接続、既定モデル、`network.roomId`、旧 none は空の設定になる。旧 room の空モデルは提供者の既定を使う。
- ダッシュボードは日本語の mistai `LlmSettings` に `LlmEnvironmentProvider` の注入ポイント (`configStore`、`catalog`、`autoFetch={false}`、`fetchVoices`、`sharingPanel`) 経由で管理対象の設定を渡す。HTTP モデル一覧は同意と権限確認の後に `createModelCatalog` の `refresh` で取得する。`status` と `subscribeStatus` で取得状態を表示し、カタログのキャッシュは既存の自動保存アダプターを通す。取得関数は background RPC の前後で `AbortSignal` を確認し、両側で設定変更後の結果を破棄する。ループバックの mistl 検出は確認後に background 経由で行い、モデルが見つかったときに接続と一覧をまとめて保存する。
- 設定の `modelInfo` は mistai の公開 API で正規化し、ルームのライブ広告は設定画面のカタログ参照に反映する。beta.3 のテキスト向け picker は音楽モデルを除外するため、作曲タスクのモデル選択は `LlmSettings` の追加欄に置く。直接 HTTP のカタログ取得はモデル ID の一覧を返すため、種別が分からない HTTP モデルも作曲タスクの設定から選択できる。
- mistai が `configStore` と `LlmLocalSettings` の adapter に書き込んだ時点で `settings-update` を送る。1 回の操作で行われるモデル選択と最近使ったモデルの更新は同じ保存にまとめる。接続の追加はフォーム送信時、既存の接続名・URL・API キーは blur または Enter で確定する。送信同意は必要な変更の確定時に取得し、HTTPS のホスト権限は承認ボタンの click 内で要求する。
- ダッシュボードは保存要求を直列化し、background が応答した `aiRevision` を次の保存に使う。background は `updatedAt` と照合し、設定と接続先別同意を同時に保存する。キャンセルや失敗では保存済みの値に戻し、両 adapter の購読者に通知する。エラーの理由は AI 設定に表示し、保存完了の snackbar は短時間に繰り返し表示しない。
- `tagging`、`mix`、`name`、`composition` は `resolveModel(config, task.ref)` で解決し、未指定・無効な参照は既定モデルに従う。テキストは HTTPS / loopback HTTP の `ai-http` または `ConsumerService` を使う。background は承認済みのルーム ID を offscreen に渡す。作曲では offscreen が自分のタスクの解決済み接続と可否を background から取得し、他の接続のキーを受け取らない。作曲プロンプト案は端末内で生成する。
- モデル提供は未対応。mistai のプロバイダーを単一ノードに載せることは可能だが、費用上限・レート制限・停止処理を拡張側に組み込む必要がある。モデル提供を設定する mistai の共有タブは出さない (`tabs` で接続とタスクだけにする)。保管庫の設定スナップショットには接続・タスク設定・送信同意・API キーを含めない。

## AI 作曲・再生・フレンド共有

- ダッシュボードは送信先、モデル、プロンプトを確認してから作曲を要求する。`modelInfo.metered` の候補は選択画面と確認ダイアログに「従量課金」と表示する。background と offscreen が現行の同意と接続先を照合し、offscreen が 1 件ずつ処理する。
- ルーム作曲は mistseed の `createSharedMistaiNode` を mistai の `createRoomConsumers` に渡し、既存のページ内ノードを共有する。`requestMusic` がモデルの厳密な選択、ジョブ作成、作成元の提供者に固定したポーリング、範囲取得と結合を行う。アプリは `maxBytes: 32 MiB` を渡し、全体の上限とポーリング間隔は mistai の既定値（3 時間と 5 秒）を使う。進捗通知から段階・割合・受信バイト数を画面に送る。中断や同意の取り消しは `AbortSignal` で伝える。上流ジョブの後処理には進捗通知から得た `JobHandle` を使い、別の期限付きシグナルで `deleteJob` を呼ぶ。DID による `peerAuth` は設定時に有効になるため、従来のノード ID で接続する。 [mistai API リファレンス](https://github.com/tik-choco-lab/mistai/blob/v0.11.0/docs/api.md)
- ルームの作曲モデル候補は mistai がデコードした `modelInfo.kind === "music"` を使う。HTTP では `/models` のメタデータと既存のモデル名による互換判定を使う。直接 HTTP の `/music` はジョブ作成から音声受信までを 3 時間とし、5 秒ごとにポーリングする。OpenRouter Lyria などの `/chat/completions` は単一リクエストまたは SSE で音声を返すため、5 分の上限を維持する。
- 作曲の実行中、background は 20 秒ごとにストレージ API を呼んで service worker のアイドルタイマーをリセットする。`WEB_RTC` で起動した offscreen 文書には Chrome による理由別の寿命制限がない。進行中の要求とジョブハンドルはメモリにあり、service worker の終了で保存結果を受け取る経路を失い、offscreen 文書の終了でジョブの追跡を失う。コンテキストの再作成後に進捗や中断操作は復元できず、提供者側のジョブが残る場合がある。 [Service worker のライフサイクル](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle) · [Offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen)
- `message.audio.data`、`message.content` の音声要素、文字列中の音声 data URL から base64 を取り出す。MP3、WAV、OGG、FLAC、M4A をヘッダーで判別し、32 MiB 以下を受け付ける。HTTPS URL のみの応答には理由を表示し、未対応の応答にはキーと型だけを表示する。プロンプト・応答値・API キーはログに出さない。
- 音声は SHA-256 に基づく `f:<sha256>`、曲メタデータは `ai:<sha256>` をキーとして保存する。mistvault のメインスナップショットに曲情報と墓標、添付スロットに暗号化した音声を含める。同期時は更新日時と墓標を比較し、墓標が同時刻の場合は削除を優先する。添付上限 (32 MiB から暗号化用の余裕 64 KiB を引いた値) や mistl の制限で送れない音声は IndexedDB に残る。同期済みの表示は保管庫の確認済み添付とメタデータの版に基づく。
- `Track.localAudioId` のある曲は `local` 出力へ送り、`WEB_RTC` で作成した常駐 offscreen document の単一の `<audio>` で再生する。無音が続いても同じ document が共有と保管庫同期を維持し、サイドパネルを開閉してもこの出力を使う。ライブラリ・プレイリストは同じ音声 ID を参照する。曲の削除は参照と一覧項目を外して墓標を作る。
- `visibility` は既定の `private` と `friends` を維持し、GLOBAL 用の `globalShare?: true` を独立して保持する。受信曲 (`source` あり) では `globalShare` を除去する。保管庫のスナップショット・検証・同期は明示された値を保持し、未設定の曲はオフのまま扱う。一般の GLOBAL 曲一覧・好みプロファイル、フレンドライブラリ、外部の曲情報補完・AI タグ付けから AI 曲を除外する。現行 AI 同意のある自作曲だけ `friends` に設定できる。
- `friends` の音声は曲ごとの AES-GCM 256 ビット鍵で暗号化する。mistlib のノードストレージへ暗号文を置き、認証済みペアルームで曲情報・SHA-256・CID・鍵を送る。受け手は CID 取得を試み、取得できない場合はペアルームの順序付き再送で受け取る。48 KiB の論理チャンクは暗号化と base64 後も 64 KiB に収めるため 24 KiB の断片で送る。保存前に復号、サイズ、SHA-256、マジックバイトを照合する。切断で未完了の転送を破棄する。公開範囲を戻すと既知の宛先に `ai-song-revoke` を送る。相手が受信済みのデータの消去は保証できない。 [mistlib の共有ストレージとメッセージ上限](https://github.com/tik-choco-lab/mistlib#features)
- 受信 offer の受付は送信者ごとに直列化し、同じ送信者・曲の処理中の版は一つに絞る。CID 取得中と分割受信中を合わせて全体 64 MiB、送信者ごとに 32 MiB の音声を予約し、暗号化に伴う 28 バイトも転送ごとに計上する。分割受信のバッファは最初の有効な断片を受け取ってから確保する。
- mistlib 0.8.0-beta.10 の WASM ストレージはノード内を確認し、見つからないか内容が CID と一致しないブロックを参加中のルームの接続経由で探す。取得には到達できるピアが対象ブロックを保持している必要がある。CID 取得は 10 秒を目安に分割転送へ切り替える。WASM 側で進行中の取得は終了まで受信枠に計上するため、空き容量によって分割転送の開始を待つ場合がある。暗号鍵は認証済みペアルームでのみ受け渡す。 [WASM のストレージリゾルバ](https://github.com/tik-choco-lab/mistlib/blob/v0.8.0-beta.10/mistlib-wasm/src/storage/resolver.rs#L17-L29) · [ローカル参照とピア取得](https://github.com/tik-choco-lab/mistlib/blob/v0.8.0-beta.10/mistlib-core/src/storage/engine.rs#L688-L718)

### GLOBAL の AI 曲公開と試聴

- `consent.global === "share"`、曲ごとの `globalShare === true`、自作 (`source` なし)、12 MiB 以下をすべて満たす曲だけ公開する。外れた時点で配信を停止して目録の `rev` を増やす。公開 ID は `g:` と 128 ビット乱数の base64url を組み合わせ、セッション開始と GLOBAL 再参加で更新する。公開 ID と端末内曲 ID の対応表は offscreen のメモリだけに保持する。
- `gai-list-req` と `gai-list { rev, songs: [{ gid, title, mime, bytes, durationSec? }] }` で最大 8 曲、UTF-8 で 64 KiB 以下の目録を交換する。hello 後に receive/share のピアが要求し、同じ目録の再送を相手ごとに 30 秒抑制する。`gai-fetch { gid, offset }` に `gai-chunk { gid, offset, data }` で応答し、音声断片は平文の base64 とする。専用パーサーで型・長さ・offset の整列・base64・上限を検証し、`ProtocolHost.receive` の前に `gai-` だけを振り分ける。core のワイヤ型には追加しない。
- 送信項目は曲名 (制御文字を除いた 80 文字以内)・mime・bytes・durationSec と音声、および一時公開 ID に限る。プロンプト・モデル・作成日時・DID・名前・sha256・`ai:` ID を GLOBAL に送らず、曲名・プロンプト・音声・公開 ID をログに出さない。同じ音声を持つ人やフレンドによる照合、および相手の録音・保存によって匿名性と回収には限界がある。
- 配信は同時 2 ピア、1 ピアあたり直近 1 時間に 36 MiB (上限サイズ 3 曲分)、全体で直近 1 時間に 96 MiB まで。配信量は 1 分単位で集計し、各集計の終了から 1 時間後に失効させる。超過時は応答しない。音声を必要時に読み、送信キャッシュは最大 2 曲・最長 60 秒に制限する。
- 受信は receive/share の間だけ行い、目録を `{ peer, gid, title, mime, bytes, durationSec? }` として background に通知する。background はセッション中のメモリだけに保持し、ピア離脱で除去する。ダッシュボードは未確認音声の注意書き、試聴、セッション中だけの非表示を提供する。曲名は JSX のテキストとして描画する。
- 試聴は操作時だけ開始し、同時 1 曲、断片ごとの要求、1 秒後に最大 3 回再送、全体 60 秒で打ち切る。offer と同じ bytes 数および音声マジックバイトを検証して既存 local 出力で再生する。音声は offscreen メモリ内で最大 2 曲・合計 24 MiB に制限し、セッション終了・GLOBAL 停止・同意変更・データの全削除で目録とともに破棄する。
- 試聴はライブラリ・履歴・聴取記録・おすすめ・同期・プレイリスト・フレンド公開・自分の GLOBAL 曲一覧に入れない。プレーヤーには「近くの人の AI 曲 (試聴)」と表示する。

## AI タグ付けと動画タイトル補助

- `background/ai-queue.ts` はメタ情報補完済み (`metaCheckedAt`) の曲を最大 10 曲ずつ、1 リクエストずつ処理する。タグが 3 個未満か、語彙の正規名・別名に完全一致または部分一致するタグがない曲が対象。英字ジャンルの部分一致は旧辞書の ASCII 単語境界も使う。新規追加、定期補完、AI の設定、手動操作で処理を再開する。直近 1 時間に最大 60 リクエストとし、再試行も送信前に記録する。
- `shared/ai-tagging.ts` は静的語彙の正規名だけを選択肢としてプロンプトに含める。曲の対象判定と応答検査は同じ `resolveTag` の直接一致を使う。応答から得た正規名を重複を除いて 1 曲あたり最大 5 タグまで既存タグに合成する。壊れた JSON は 1 回だけ再試行し、その後は未処理として次回に回す。
- `aiTitleFallback` の曲では、正規化した候補の曲名が元の動画タイトルに含まれ、アーティスト名が動画タイトルかチャンネル名に含まれる場合に iTunes で照合する。信頼できる一致があり、両方の長さが既知なら差が 20 秒以内の候補を採用する。
- タグ補完の完了時刻は `aiCheckedAt`、曲名照合の完了時刻は `aiNameCheckedAt` に保存する。iTunes の取得に失敗したら `aiNameLookup` に候補と次回の試行時刻を保存し、既存の定期補完で iTunes 照合だけを再試行する。待機時間は 30 秒から最大 15 分。
- AI ルームごとに offscreen の単一ノードでリースと購読を持つ。提供者広告は正規化して比較し、ピアごとに 5 秒に 1 回まで処理する。一覧はルームごとに最大 32 件とし、変更通知は 1 秒間にまとめる。
- テキスト AI は mistai の `selectProvider` を厳密選択で呼ぶ。モデルを明示した要求はそのモデルを広告した提供者に限る。`network-auto` ではモデル一覧を省略した提供者の既定モデルも利用でき、空配列で広告した提供者は候補から外す。同順位からは公開 API がランダムに 1 件を選ぶ。
- mistai の `ConsumerService` に要求ごとの `AbortSignal` を渡し、要求を一度だけ送信する。これは beta.3 の `ConsumerClient` の既定 `retry: false` と同じ動作で、従量課金モデルにも適用する。切断時は要求を終了し、ルーム再参加後の送信は新規要求から行う。HTTP の場合は background が OpenAI 互換 API を呼ぶ。推論設定はテキストタスクの選択に従い、既定は `none`。タイムアウトはルームが 200 秒、HTTP が 60 秒。
- タグ付けと曲名候補は同じ接続・モデル・認証・推論設定なら一つの要求にまとめる。条件が異なるときは曲名候補用のモデルにタイトル解析用の項目だけを送る。GLOBAL の AI 曲は既存音声の目録と試聴を行う。
- AI へ送る楽曲データは曲名・アーティスト名・既存タグと動画タイトル照合の要否。API キーは指定 API への認証で使う。プロンプトや応答本文はログに記録しない。

## ネットワーク診断ログ

ダッシュボードの「開発者向けの情報を表示する」と「この端末でネットワークログを記録する」が両方オンの間だけ記録する。記録スイッチは `networkDiagnosticsEnabled` として `chrome.storage.local` に保存し、既定はオフ。開発者向け表示は vault で同期されるため、端末で明示的に記録を選べるようにした。どちらかをオフにすると両方の発生元のバッファを消去する。無効時は記録関数が詳細の生成、時刻取得、JSON 化より先に戻る。HTTP は元の fetch の Promise をそのまま返す。

| 発生元 | 種類 | 記録する情報 |
|---|---|---|
| background | 接続状態 | GLOBAL の `offline` / `connecting` / `online` / `error` と推移の理由。例は offscreen の起動、参加失敗、同意設定での GLOBAL 停止。 |
| offscreen | P2P | mistlib の初期化、Nostr シグナリングの開始とリレー数、GLOBAL・ペア・招待・AI ルームの参加や退出、再試行の待ち時間、接続・切断・トポロジのイベント。エラー種別と固定の診断文。 |
| offscreen | ワイヤ | メッセージの種類、送受信方向、バイト数、版違い・サイズ超過・形式不正などの拒否理由。 |
| offscreen | AI | `composition-progress` は段階が変わったときの段階、割合、受信バイト数、提供者のハッシュ。`composition-error` は固定の失敗種別、取得できたエラーコードと HTTP ステータス、組み込みエラーの名前。 |
| background / offscreen | HTTP | 既知サービスのホストと固定のパス種別、メソッド、HTTP ステータス、レスポンスヘッダーまでの所要時間、失敗の種類。 |

P2P イベントは mistlib-web の公開 `EVENT_*` 定数で識別する。offscreen は mistlib より先に `RTCPeerConnection` を包み、各接続が初めて `connected` になったときに `getStats()` の選択済み候補ペアから `peer-path` を 1 件記録する。内容は直接か中継か（`connection`）、自端末と相手の候補種別（`host` / `srflx` / `prflx` / `relay`）、接続までの時間だけで、アドレス・ポート・候補 ID は写さない。共有ノードの接続はルームをまたぐため、ルームは付けない。AI ルームではデコードに失敗したときも、上限内の JSON から既知の種別を記録し、未知の種別は `unknown` に置き換える。共有ノード上の OAI トンネル・音声など、テキスト AI の担当外にある有効なメッセージは `ignored`（情報）として扱う。DID hello も mistai の公開検証を通った場合に `ignored` とする。版違いと形式不正はそれぞれ拒否理由を記録する。受信した `llm_error` は mistai と mistl の既知の固定コードを記録し、未知のコードは `other` に置き換える。テキスト要求の失敗では、background の `aiStatus` に mistai の固定コードと日本語の定訳を保存する。ワイヤのサイズは UTF-8 のバイト数で記録する。

mistseed の共有ノードが出す参加・送信失敗のデバッグ出力には、ビルド時に固定メッセージだけを残す。

ルームへの参加と退出は Nostr リレーへの発見メッセージの送信を伴うため、再参加の回数を抑える。GLOBAL の再試行は 1 秒から最大 5 分、AI ルームは 5 秒から最大 5 分の指数バックオフとし、参加後 60 秒以上つながっていた場合だけ待ち時間を最初の段階に戻す。スリープ復帰やオンライン復帰による GLOBAL の再参加は、相手とつながっている間は行わず、30 秒に 1 回までとする。見送った再参加は `ignored`（`rejoin-connected` / `rejoin-cooldown`）として記録する。mistlib 0.8.0-beta.10 の WASM は、リレーの NOTICE を `WasmNostrSignaler: relay notice: …` として `console.warn` に出す。送信間隔の制御は OK・CLOSED・NOTICE のうち `rate-limited:` で始まる文面にだけ反応し、`rate limited` の通知では変わらない。offscreen はこのうち `rate limited` の通知を拡張機能のエラー一覧に出さず、診断ログに `ignored`（`rate-limit`）として残す。それ以外の通知と接続失敗の警告はそのまま出す。

HTTP は拡張機能が呼ぶ Spotify の OAuth・API・公開埋め込みの取得、iTunes、MusicBrainz、LRCLIB、YouTube oEmbed、HTTP AI、`data.tik-choco.com` のリレー一覧を共通の `diagnosticFetch` で計測する。ブラウザーが直接読み込む iframe・画像と、ライブラリ内部の通信は対象外。Fetch が通信障害と CORS を同じ `TypeError` として返す場合は `network-or-cors` と記録する。mistlib の公開イベントは取得する。現行版の WASM ログレベルは初期化前に設定する方式で、秘匿化できるログ受け口やシグナリング・ICE 候補単位の公開イベントがないため、内部のデバッグ出力は有効化しない。

`src/shared/network-diagnostics.ts` は、AI の種別とエラーコードを含む許可リスト上の固定値と、範囲を検査した数値を取り込む。HTTP の本文・ヘッダー・クエリ、未知のホストと URL パス、曲名・アーティスト名、モデル名、プロンプト、トークン・API キー、DID・鍵、招待コード・ルーム ID・ジョブ ID、IP・ICE 候補の詳細、自由形式のエラー文とスタックは記録しない。提供者を含むピア ID は各バッファ内でだけ相関できるソルト付きの 8 桁ハッシュに置き換える。消去時にソルトも破棄する。

background と offscreen は別々のメモリ上のリングバッファを持つ。それぞれ最大 1,000 件・512 KiB、1 件最大 2 KiB（UTF-8 の JSON で計測）。古い項目から追い出す。service worker の停止や offscreen 文書の終了で、その発生元の記録は消える。記録と消去にストレージ書き込みを要しないよう、ログは `storage.local` にも `storage.session` にも保存しない。offscreen の記録設定は background が起動時の設定と変更時の拡張機能内メッセージで伝える。

開発者モードの設定画面で、background が両方のログを集めて時刻順に表示する。種類と重要度で絞り込める。コピーと JSON 保存は、拡張機能の版、`PROTOCOL_VERSION`、ブラウザー名と版、現在の GLOBAL の状態を先頭に付け、取得した全項目を書き出す。消去は両方の発生元に適用する。ログを外部に自動送信しない。

## データ (chrome.storage.local)

| キー | 型 |
|---|---|
| `library` | `LibraryEntry[]`。`metaCheckedAt`、`aiCheckedAt`、`aiNameCheckedAt` は各補完の完了時刻、`aiTitleFallback` と `aiVideoSource` は動画取り込み時の曲名照合情報、`aiNameLookup` は未確認の候補と再試行情報、`source` は音楽サイトからの手動追加・自動取り込み元 |
| `libraryDeleted` | 主曲キーから削除時刻への対応。ライブラリの `updatedAt` と比較して復元時に使う |
| `libraryPrunedBefore` | ライブラリの墓標整理後に古い曲の復活を防ぐ境界。旧データの既定値は `0` |
| `peers` | `Record<string, PeerState>` (最後の確認から 7 日で失効、最大 50 件) |
| `peersProtocol` | GLOBAL ピアキャッシュのワイヤ版番号 |
| `friendState` | 表示用のフレンド・招待・申請・解除・受信ライブラリ。秘密値とペア鍵は offscreen のオリジン `localStorage` に保存する |
| `mixStore` | ミックス ID ごとの `items`、`deleted`、`prunedBefore`。項目は更新日時と再生用の曲のスナップショットを含む。旧 `mixes` / `mixTracks` から移行し、既存処理向けに互換形式も保持する |
| `playlists` | UUID ごとのプレイリスト本体 `items`、削除時刻 `deleted`、墓標掃除の境界 `prunedBefore` |
| `smartPlaylistsV1` | 自分用のスマートプレイリスト条件、削除時刻、墓標掃除の境界。曲の配列は保存しない |
| `recommendations` | `Recommendation[]` |
| `settings` | `{ displayName, shareByDefault, autoImport, overlayEnabled, overlayHiddenSites, playbackTarget, aiTaggingEnabled, spotifyClientId, ai, aiLocal }`。`displayName` はフレンドで使う名前、`shareByDefault` と `autoImport` の既定は `false`、`aiTaggingEnabled` の既定は `true`。`playbackTarget` は `"tab"` または `"panel"` で、既定は `"tab"`。旧ページ内再生の保存値は読み込み時に破棄する。`overlayHiddenSites` は重複なしで最大 200 件、既定は空。`settings.ai` は `SharedLlmConfigV1`、`settings.aiLocal` は `LlmLocalSettings` |
| `settingsUpdatedAt` | バックアップ対象の設定が変更された時刻 |
| `player` | `{ queue: Track[], queueIndex, source, playlistShuffled?, playlistRetained?, queueOrder? }`。再生元は `mix`、`library`、`recommendations`、`friend`、`mix:<id>`、`playlist:<id>`。`queueOrder` はシャッフル前の各項目の位置 |
| `overlayUiDefault` | `{ x, y, minimized }`。最後に確定した位置・最小化。状態のないタブの初期値に使う。旧 `overlayUi` から移行する |
| `did` | 公開の Ed25519 `did:key` 文字列だけを保存する。署名に使う鍵は mistseed の既定どおり拡張機能自身の `localStorage` に置き、chrome.storage・background・ピアには渡さない。鍵を読むのは `src/offscreen/did-signer.ts` だけで、ほかのコードは取り出し不可の `CryptoKey` を包んだ `DidSigner` を受け取る |
| `migrations.anonShareV2` | 全曲の shared と settings.shareByDefault を false に戻す適用済みフラグ。旧 anonShareV1 の自動共有を取り消す |
| `consent` | version、decidedAt、global (`off` / `receive` / `share`)、autoImport、allSites。未保存・旧版は未同意 |
| `aiConsent` | AI の送信前確認を行った時刻と承認済みの接続先・モデルの一覧。旧版の単一承認も同じ接続先・モデルで有効 |
| `spotifyAuth` | `{ accessToken, refreshToken, expiresAt }` |
| `metaCache` | 正規化された曲キーごとの補完結果。TTL 30 日、最大 500 件 LRU |
| `aiTagCache` | `trackKeys` の `ta:` キーごとの検証済みタグと曲名候補。直近の書き込み最大 500 キー |
| `aiRequestTimes` | 直近 1 時間の送信予約時刻。worker 再起動後もレート上限を維持 |
| `aiStatus` | 承認済み AI ルームごとの提供者と接続状態、進行状態、最後の成功・失敗時刻 |
| `aiSongs` | 音声ハッシュから曲情報への `items` と、削除時刻の `deleted`。曲情報は名前・プロンプト・モデル・形式・サイズ・添付参照・日時・公開範囲と受信元を保持する |
| `aiSongBackup` | 曲ごとの確認済みバックアップ状態と曲の更新日時 |

## タブごとの表示状態 (chrome.storage.session)

`overlayTabs` は tabId ごとの `{ overlayUi?, hidden }` を保存する。background が唯一の書き込み主体となり、コンテンツスクリプトの再接続後も同じタブの状態を返す。タブを閉じたらエントリーを削除する。サイト単位の非表示と全体の表示設定は `chrome.storage.local` の `settings` に保存する。
