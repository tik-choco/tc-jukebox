# Third-party notices

## Mr Dafoe

TC Jukebox のロゴの字形は Mr Dafoe に基づき、SVG のパスとして使用しています。

- Copyright (c) 2011 Alejandro Paul / Sudtipos (sudtipos@sudtipos.com)
- Reserved Font Name (予約フォント名) "Mr Dafoe"
- SIL Open Font License, Version 1.1

[ライセンス全文](licenses/MrDafoe-OFL.txt)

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
