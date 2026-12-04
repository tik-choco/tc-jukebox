# Chrome ウェブストアの掲載素材

Developer Dashboard で入力・アップロードする内容です。

| 入力先 | 素材 |
|---|---|
| ストアの掲載情報 → 説明 | [短い説明と詳しい説明](LISTING.md#説明文)から、日本語・英語・簡体字中国語それぞれの文面を入力 |
| ストアの掲載情報 → スクリーンショット | 1280×800 の実画面 PNG。日本語の「はじめに」「ライブラリ」「プレイリスト」と、英語の初回設定フォームを使用 |
| ストアの掲載情報 → 小さいプロモーションタイル | [プロモーション画像](promo-small.png)（440×280 PNG） |
| プライバシーへの取り組み → 単一目的・権限の用途 | [単一目的](LISTING.md#単一目的-single-purpose)と[権限の説明](LISTING.md#権限の説明-permission-justification) |
| プライバシーへの取り組み → データの使用 | [データの種類・用途と申告](LISTING.md#データの使用-privacy-practices) |
| プライバシーへの取り組み → プライバシーポリシー | [プライバシーポリシーの公開 URL](LISTING.md#プライバシーポリシーの-url) |
| 審査担当者への案内 | [審査メモ](LISTING.md#審査メモ) |

英語と簡体字中国語の説明文・単一目的・権限の説明・審査メモは、次のファイルにあります。

- [English listing](listing.en.md)
- [简体中文上架信息](listing.zh-CN.md)

ポリシーの参照先は、取得済みの公開ブランチにある日本語・英語・簡体字中国語の本文と照合済みです。提出前にログアウトしたブラウザーで公開 URL を開き、各言語の本文が読めることを確認してください。

## スクリーンショットの撮影

実画面の PNG は撮影待ちです。撮影時は本番ビルドを新規のブラウザープロファイルに読み込み、ネットワークを遮断します。ライブラリとプレイリストには架空の曲を使います。英語の画面では初回設定フォームが英語で表示され、共通のナビゲーションは日本語で表示されます。

DevTools から展開済み拡張機能を読み込める Chromium で次のコマンドを実行します。

```sh
npm run build
chrome_bin=$(command -v chromium || command -v google-chrome || command -v chrome)
node scripts/ui-screenshots.mjs "$chrome_bin" dist --store ja
node scripts/ui-screenshots.mjs "$chrome_bin" dist --store en
```

撮影後、`welcome-ja.png`、`library-ja.png`、`playlists-ja.png`、`welcome-en.png` の寸法と表示内容を確認してから掲載先へアップロードします。
