# Third-party notices

## Lucide

操作アイコンには `lucide@1.73.0` を使用しています。

- ISC License
- Copyright (c) 2026 Lucide Icons and Contributors
- 一部のアイコンは Feather に由来し、MIT License で提供されています。
- Copyright (c) 2013-present Cole Bemis

[ISC と Feather MIT の全文](licenses/Lucide-ISC.txt)

## Mr Dafoe

Neon、Miami Neon '86、カスタムテーマのロゴの字形は Mr Dafoe に基づき、SVG のパスとして使用しています。

- Copyright (c) 2011 Alejandro Paul / Sudtipos (sudtipos@sudtipos.com)
- Reserved Font Name (予約フォント名) "Mr Dafoe"
- SIL Open Font License, Version 1.1

[ライセンス全文](licenses/MrDafoe-OFL.txt)

## テーマ別ロゴの字形

ロゴの「TC Jukebox」と小型の「TC」は、開発時に Google Fonts のフォントから SVG パスへ変換しています。取得元はコミット `5026800714d07231937d92eb4cceabf06e05d74e` に固定しました。`opentype.js` 1.3.4 を一時ディレクトリで使い、100 px・カーニング有効・座標小数点1桁でアウトライン化しています。字形を変えず、輪郭の外接矩形に6 pxの余白を加えています。

| テーマ | 書体と取得元 | ライセンス全文 |
| --- | --- | --- |
| Standard | [Poppins SemiBold](https://github.com/google/fonts/blob/5026800714d07231937d92eb4cceabf06e05d74e/ofl/poppins/Poppins-SemiBold.ttf) | [OFL 1.1](licenses/Poppins-OFL.txt) |
| Miami Neon '86 | 既存の Mr Dafoe | [OFL 1.1](licenses/MrDafoe-OFL.txt) |
| New York Concrete | [Anton Regular](https://github.com/google/fonts/blob/5026800714d07231937d92eb4cceabf06e05d74e/ofl/anton/Anton-Regular.ttf) | [OFL 1.1](licenses/Anton-OFL.txt) |
| Los Angeles '92 | [UnifrakturCook Bold](https://github.com/google/fonts/blob/5026800714d07231937d92eb4cceabf06e05d74e/ofl/unifrakturcook/UnifrakturCook-Bold.ttf) | [OFL 1.1](licenses/UnifrakturCook-OFL.txt) |
| San Francisco Fog | [Michroma Regular](https://github.com/google/fonts/blob/5026800714d07231937d92eb4cceabf06e05d74e/ofl/michroma/Michroma-Regular.ttf) | [OFL 1.1](licenses/Michroma-OFL.txt) |
| Las Vegas Jackpot | [Monoton Regular](https://github.com/google/fonts/blob/5026800714d07231937d92eb4cceabf06e05d74e/ofl/monoton/Monoton-Regular.ttf) | [OFL 1.1](licenses/Monoton-OFL.txt) |
| Los Angeles Money | [Kaushan Script Regular](https://github.com/google/fonts/blob/5026800714d07231937d92eb4cceabf06e05d74e/ofl/kaushanscript/KaushanScript-Regular.ttf) | [OFL 1.1](licenses/KaushanScript-OFL.txt) |
| Miami Sunset | [Yellowtail Regular](https://github.com/google/fonts/blob/5026800714d07231937d92eb4cceabf06e05d74e/apache/yellowtail/Yellowtail-Regular.ttf) | [Apache 2.0](licenses/Yellowtail-Apache-2.0.txt) |
| Mint Night | [Archivo Black Regular](https://github.com/google/fonts/blob/5026800714d07231937d92eb4cceabf06e05d74e/ofl/archivoblack/ArchivoBlack-Regular.ttf) | [OFL 1.1](licenses/ArchivoBlack-OFL.txt) |
| Peach Sky | [Rubik Mono One Regular](https://github.com/google/fonts/blob/5026800714d07231937d92eb4cceabf06e05d74e/ofl/rubikmonoone/RubikMonoOne-Regular.ttf) | [OFL 1.1](licenses/RubikMonoOne-OFL.txt) |

- Poppins — Copyright 2020 The Poppins Project Authors (https://github.com/itfoundry/Poppins). OFL の著作権表示に予約フォント名の指定はありません。標準テーマでは静的な SemiBold (600) の字形を使います。
- Anton — Copyright 2020 The Anton Project Authors.
- UnifrakturCook — Copyright (c) 2010, j. 'mach' wust, with Reserved Font Name UnifrakturCook. Copyright (c) 2009, Peter Wiegel.
- Michroma — Copyright 2011 The Michroma Project Authors.
- Monoton — Copyright (c) 2011 by vernon adams, with Reserved Font Name Monoton.
- Kaushan Script — Copyright (c) 2011, Pablo Impallari and Igino Marini, with Reserved Font Name Kaushan Script.
- Yellowtail — Copyright (c) 2011 by Brian J. Bonislawsky DBA Astigmatic (AOETI). SVG パス化によりファイル形式を変更しています。
- Archivo Black — Copyright 2017 The Archivo Black Project Authors (https://github.com/Omnibus-Type/ArchivoBlack).
- Rubik Mono One — Copyright 2015 The Rubik Project Authors. 等幅の書体のため、「TC」と「Jukebox」を別々にアウトライン化し、語の間隔だけを 85 から 28 に詰めています。字形は変えていません。

本文は OS のシステムフォントを使います。Poppins SemiBold と幅の広い Michroma はロゴに限定しています。Montserrat、Inter、Noto Sans JP は採用していません。日本語フォントの同梱サイズと本文の読みやすさを考慮した方針です。フォントファイルは配布物に含めず、実行時にリモートフォントを取得しません。

New York Concrete は他社ブランドのロゴ書体として知られる Pricedown の模倣を避けるため Anton を使います。Rage Italic と Old English Text MT は商用フォントのため採用せず、Miami Neon '86 は Mr Dafoe、Los Angeles '92 は UnifrakturCook を使います。

## MusicBrainz genre names

タグ語彙には MusicBrainz のジャンル名から選んだ 113 件を使用しています。既存の語彙への親子関係は TC Jukebox で選定しています。

- MusicBrainz / MetaBrainz Foundation and contributors
- CC0 1.0 Universal
- 対象はコアデータのジャンル名です。
- `scripts/fetch-musicbrainz-genres.mjs` で開発時に取得し、`src/core/tag-vocabulary-musicbrainz.ts` に保存しています。

[データライセンス](https://musicbrainz.org/doc/About/Data_License) · [コアデータの内訳](https://musicbrainz.org/doc/MusicBrainz_Database) · [CC0 全文](https://creativecommons.org/publicdomain/zero/1.0/) · [取得 API](https://musicbrainz.org/ws/2/genre/all?fmt=txt)

## iTunes genre spellings

手作りのタグ語彙の別名と追加項目には、Apple の公開ジャンル一覧で確認した音楽ジャンルの表記を参照しています。座標と親子関係は TC Jukebox の定義です。

[Apple の公開ジャンル一覧](https://itunes.apple.com/WebObjects/MZStoreServices.woa/ws/genres?id=34)

## mistai (MPL-2.0)

TC Jukebox は [@tik-choco/mistai](https://github.com/tik-choco-lab/mistai) 0.11.0 を Mozilla Public License 2.0 の下で使っています。ライセンス本文は配布物の `mistai-LICENSE` にあります。

拡張機能の同意と権限の流れを守るため、`LlmEnvironmentProvider` / `LlmSettings` の公開注入ポイント (`configStore`・`catalog`・`autoFetch={false}`・`fetchVoices`・`sharingPanel`) を通じて設定ストア・モデル一覧取得・共有パネルをホスト側で制御しており、ライブラリのファイル自体の改変は行っていません。

## UI Moments

ばねとラバーバンドの計算を UI Moments の `gallery/originals/interaction.mjs` から TypeScript に移植し、操作時の表現もギャラリーを参考にしました。

- MIT License
- Copyright (c) 2026 guanmo-ai
- Commit `a82d4693aa965034e676f0abf3bd4fcbdac8243c`

[ライセンス全文](licenses/UI-Moments-MIT.txt)

## noble cryptography

フレンド承認の鍵共有で使う ML-KEM-768 に `@noble/post-quantum` 0.8.1 と、その依存の `@noble/hashes` 2.5.1、`@noble/curves` 2.5.2 を使用しています。

- MIT License
- Copyright (c) 2022, 2024 Paul Miller (https://paulmillr.com)

[ライセンス全文](licenses/noble-MIT.txt)
