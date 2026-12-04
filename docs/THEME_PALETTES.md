# プリセットテーマの配色

指定の背景・面・境界の淡色・primary・secondary・accent は塗りの値をそのまま保持する。本文用システムフォントは共通。後述のプリセットの派生文字色は HSL の色相と彩度を固定して明度だけを調整し、丸めた sRGB 値で検査する。補助文字と操作文字は hover・focus・pressed・dragged・disabled の合成色も検査する。glass は不透明にして背景画像に依存せず検査する。

## 標準テーマ

標準は指定値を保持し、`ui.css` の `:root, :host` を初期表示の基底として使う。OS のダーク配色は `:not([data-appearance="light"])` の条件付きで適用し、明示のダークは `[data-appearance="dark"]` に同じ値を置く。外観設定のスウォッチは次の primary・secondary・tertiary・surface を表示する。

| トークン | light | dark |
|---|---|---|
| `--color-background` | #f6f6f7 | #121214 |
| `--color-primary`, `--color-primary-text` | #2563eb | #8ab4f8 |
| `--color-action` | #1d4ed8 | #a8c7fa |
| `--color-primary-state` | #1b1b1f | #121214 |
| `--color-primary-container` | #dbeafe | #1e3a5f |
| `--color-on-primary-container` | #1e3a8a | #d3e3fd |
| `--color-secondary` | #64748b | #94a3b8 |
| `--color-accent-text` | #475569 | #b6c2d2 |
| `--color-secondary-container` | #e2e8f0 | #2f3541 |
| `--color-on-secondary-container` | #1e293b | #dfe5ee |
| `--color-tertiary` | #b45309 | #fbbf24 |
| `--color-sub-text` | #92400e | #fbbf24 |
| `--color-tertiary-container` | #fef3c7 | #452b08 |
| `--color-on-tertiary-container` | #78350f | #fde8b8 |
| `--color-surface` | #ffffff | #1c1c1f |
| `--color-on-surface` | #1b1b1f | #e8e8ea |
| `--color-surface-variant` | #f6f6f7 | #2a2a2e |
| `--color-on-surface-variant` | #5f6368 | #a9abb1 |
| `--color-outline`, `--color-outline-variant` | #80868b | #84878e |
| `--color-surface-container-lowest` | #ffffff | #121214 |
| `--color-surface-container-low` | #fdfdfd | #17171a |
| `--color-surface-container` | #fbfbfb | #1c1c1f |
| `--color-surface-container-high` | #f8f8f9 | #232326 |
| `--color-surface-container-highest` | #f6f6f7 | #2a2a2e |
| `--color-inverse-surface` | #1b1b1f | #e8e8ea |
| `--color-inverse-on-surface` | #f4f4f5 | #1b1b1f |
| `--glass-outline` | #6f747b | #9a9da4 |
| `--glass-on-surface-variant` | #44474c | #d0d2d6 |
| `--glass-on-action` | #1e40af | #d3e3fd |
| `--glass-progress-rail` | #c4c7cc | #5c5f66 |
| `--color-scrim` | rgb(0 0 0 / 50%) | rgb(0 0 0 / 65%) |
| `--glass-highlight` | transparent（従来値） | rgb(255 255 255 / 10%) |
| `--glass-shadow` | rgb(0 0 0 / 16%) | rgb(0 0 0 / 40%) |

ライトの `--color-on-primary`・`--color-on-accent`・`--color-on-sub` は #ffffff、ダークは #121214。ダークの `--glass-on-surface` は #e8e8ea、`--color-on-disabled` は #c7c9cc。指定外のエラー・成功・警告色、ライトの無効文字色は従来値を保持する。

指定外の `--color-focus` は primary、`--color-accent` は secondary、`--color-sub` は tertiary に合わせる。`--color-on-secondary` と `--color-on-tertiary` は対応する on-accent・on-sub に合わせ、ライトの `--glass-on-surface` は on-surface の #1b1b1f に合わせる。グラフの peer 色とロゴ色は従来値を保持する。高コントラストでは全テーマの outline・補助文字・無効文字を on-surface に、glass の outline・補助文字を glass-on-surface に再適用する。

標準からカスタムテーマを作る初期入力はアクセント #2563eb、面の色味 #f6f6f7。カスタム生成は入力の読みやすさを調整する既存の方式を使う。ビジュアライザーの標準配色は `--color-primary` などの意味別トークンを参照し、外観の変更に追従する。

標準ライトの操作中は、指定値の HSL の色相と彩度を固定し、明度だけを下げた派生色を使う。丸めた sRGB 値で、状態レイヤーを合成した背景とのコントラストを検査する。

| トークン | 元の値 | 派生の値 | 用途 |
|---|---|---|---|
| `--color-on-surface-variant-dragged` | #5f6368 | #5c5f64 | ドラッグ中の行の補足文字。白いカード上で 4.61:1、低い面で 4.54:1 |
| `--color-switch-thumb-unchecked-active` | #80868b | #7d8389 | 未選択スイッチのフォーカス・押下時のつまみ。12% の状態レイヤー上で 3.02:1 |

ドラッグ中の補足文字は標準ライト以外では `--color-on-surface-variant` を使う。未選択スイッチのつまみは、状態用の派生色が指定されていない場合と高コントラスト時に `--color-outline` を使う。

## 入力と M3 の役割

| 入力 | CSS トークン |
|---|---|
| bg | color-background, color-surface-container-lowest |
| surface | color-surface |
| bg と surface の中間 | color-surface-variant, color-surface-container-low, color-surface-container, color-surface-container-high, color-surface-container-highest |
| border | color-outline-variant。操作上必要な境界は color-outline |
| text | color-on-surface, glass-on-surface |
| muted | color-on-surface-variant。状態合成で必要な場合は明度補正 |
| primary | color-primary。文字は color-primary-text、操作文字は color-action |
| secondary | color-secondary, color-accent。文字は color-accent-text |
| accent | color-tertiary, color-sub。文字は color-sub-text |
| 操作の境界 | color-control-outline は新プリセットのみ color-outline を参照。サイドパネルのキューボタンで使用 |
| 都市テーマのロゴのグラデーション | theme-logo-start は primary、theme-logo-end は secondary の明度補正。各端点7:1、補間色4.5:1以上 |

## 明度補正の一覧

指定色から変更したトークンをすべて記載する。同じ値を使う派生役割は同じ行にまとめる。コンテナーは背景との混色、on-* はその塗りに対してコントラストが高い黒または白を選ぶ。

都市テーマの未選択スイッチの操作中は、outline の HSL の色相と彩度を固定し、明度だけを調整する。`--color-switch-thumb-unchecked-hover` は `--color-switch-thumb-unchecked-active` を参照する。コントラスト比は状態レイヤーを合成した背景に対する値で、ホバーは 8%、フォーカス・押下は 12%。

| テーマ | 外観 | トークン | 元の値 | 派生の値 | 理由 |
|---|---|---|---|---|---|
| Miami Neon '86 | light | `--color-on-surface-variant`, `--color-on-disabled`, `--glass-on-surface-variant` | #7a5c8f | #6b517e | 補助文字・無効状態・操作状態で4.5:1 |
| Miami Neon '86 | light | `--color-action`, `--glass-on-action` | #d81b7a | #ae1662 | 操作状態・ドラッグ中の文字4.5:1 |
| Miami Neon '86 | light | `--color-accent-text`, `--color-chart-peer` | #008fa3 | #007d8f | 文字4.5:1、グラフの識別 |
| Miami Neon '86 | light | `--color-sub-text` | #e0661a | #b95416 | 通常面の文字4.5:1 |
| Miami Neon '86 | light | `--color-outline`, `--glass-outline` | #f5c6de | #e362a4 | 操作に必要な境界3:1 |
| Miami Neon '86 | light | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #e362a4 | #e04f99 | 未選択スイッチのつまみ。ホバー時 3.22:1、フォーカス・押下時 3.03:1 |
| Miami Neon '86 | light | `--color-on-primary-container` | #d81b7a | #ad1662 | コンテナー文字・操作状態4.5:1 |
| Miami Neon '86 | light | `--color-on-secondary-container` | #008fa3 | #006776 | コンテナー文字・操作状態4.5:1 |
| Miami Neon '86 | light | `--color-on-tertiary-container` | #e0661a | #9b4612 | コンテナー文字・操作状態4.5:1 |
| Miami Neon '86 | light | `--color-warning` | #e0661a | #b95416 | 警告文字4.5:1 |
| Miami Neon '86 | light | `--theme-logo-start` | #d81b7a | #a3145c | グラデーション全体の文字4.5:1を保つ余裕 |
| Miami Neon '86 | light | `--theme-logo-end` | #008fa3 | #005d6a | グラデーション全体の文字4.5:1を保つ余裕 |
| Miami Neon '86 | dark | `--color-action`, `--glass-on-action` | #ff2e97 | #ff7bbd | 操作状態・ドラッグ中の文字4.5:1 |
| Miami Neon '86 | dark | `--color-outline`, `--glass-outline` | #3a2670 | #7051c4 | 操作に必要な境界3:1 |
| Miami Neon '86 | dark | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #7051c4 | #7e61ca | 未選択スイッチのつまみ。ホバー時 3.28:1、フォーカス・押下時 3.03:1 |
| Miami Neon '86 | dark | `--color-on-primary-container` | #ff2e97 | #ff40a0 | コンテナー文字・操作状態4.5:1 |
| Miami Neon '86 | dark | `--theme-logo-start` | #ff2e97 | #ff76bb | グラデーション全体の文字4.5:1を保つ余裕 |
| New York Concrete | light | `--color-on-surface-variant`, `--color-on-disabled`, `--glass-on-surface-variant` | #5f6a73 | #515a62 | 補助文字・無効状態・操作状態で4.5:1 |
| New York Concrete | light | `--color-sub-text` | #f2c230 | #8b6a09 | 通常面の文字4.5:1 |
| New York Concrete | light | `--color-outline`, `--glass-outline` | #d0d4d8 | #838d98 | 操作に必要な境界3:1 |
| New York Concrete | light | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #838d98 | #7c8692 | 未選択スイッチのつまみ。ホバー時 3.21:1、フォーカス・押下時 3.03:1 |
| New York Concrete | light | `--color-on-secondary-container` | #736445 | #67593e | コンテナー文字・操作状態4.5:1 |
| New York Concrete | light | `--color-on-tertiary-container` | #f2c230 | #785c08 | コンテナー文字・操作状態4.5:1 |
| New York Concrete | light | `--color-warning` | #f2c230 | #8b6a09 | 警告文字4.5:1 |
| New York Concrete | light | `--theme-logo-start` | #44596b | #405465 | グラデーション全体の文字4.5:1を保つ余裕 |
| New York Concrete | light | `--theme-logo-end` | #736445 | #5c5037 | グラデーション全体の文字4.5:1を保つ余裕 |
| New York Concrete | dark | `--color-on-surface-variant`, `--color-on-disabled`, `--glass-on-surface-variant` | #9aa3ab | #b8bec4 | 補助文字・無効状態・操作状態で4.5:1 |
| New York Concrete | dark | `--color-primary-text` | #7c96ab | #8099ae | 通常面の文字4.5:1 |
| New York Concrete | dark | `--color-action`, `--glass-on-action` | #7c96ab | #b0c0cc | 操作状態・ドラッグ中の文字4.5:1 |
| New York Concrete | dark | `--color-outline`, `--glass-outline` | #3b434b | #6b7a88 | 操作に必要な境界3:1 |
| New York Concrete | dark | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #6b7a88 | #7b8a97 | 未選択スイッチのつまみ。ホバー時 3.31:1、フォーカス・押下時 3.03:1 |
| New York Concrete | dark | `--color-on-primary-container` | #7c96ab | #93a9ba | コンテナー文字・操作状態4.5:1 |
| New York Concrete | dark | `--color-on-secondary-container` | #a8956f | #b5a584 | コンテナー文字・操作状態4.5:1 |
| New York Concrete | dark | `--theme-logo-start` | #7c96ab | #aebecb | グラデーション全体の文字4.5:1を保つ余裕 |
| New York Concrete | dark | `--theme-logo-end` | #a8956f | #c7bba2 | グラデーション全体の文字4.5:1を保つ余裕 |
| Los Angeles '92 | light | `--color-on-surface-variant`, `--color-on-disabled`, `--glass-on-surface-variant` | #75654f | #645644 | 補助文字・無効状態・操作状態で4.5:1 |
| Los Angeles '92 | light | `--color-primary-text` | #b85f0e | #a9570d | 通常面の文字4.5:1 |
| Los Angeles '92 | light | `--color-action`, `--glass-on-action` | #b85f0e | #89460a | 操作状態・ドラッグ中の文字4.5:1 |
| Los Angeles '92 | light | `--color-outline`, `--glass-outline` | #e0cda8 | #a9843c | 操作に必要な境界3:1 |
| Los Angeles '92 | light | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #a9843c | #a17d39 | 未選択スイッチのつまみ。ホバー時 3.22:1、フォーカス・押下時 3.03:1 |
| Los Angeles '92 | light | `--color-on-primary-container` | #b85f0e | #8c480b | コンテナー文字・操作状態4.5:1 |
| Los Angeles '92 | light | `--color-on-secondary-container` | #1f6e2b | #1d6528 | コンテナー文字・操作状態4.5:1 |
| Los Angeles '92 | light | `--theme-logo-start` | #b85f0e | #7d4009 | グラデーション全体の文字4.5:1を保つ余裕 |
| Los Angeles '92 | light | `--theme-logo-end` | #1f6e2b | #1a5c24 | グラデーション全体の文字4.5:1を保つ余裕 |
| Los Angeles '92 | dark | `--color-on-surface-variant`, `--color-on-disabled`, `--glass-on-surface-variant` | #b3a58c | #b7aa92 | 補助文字・無効状態・操作状態で4.5:1 |
| Los Angeles '92 | dark | `--color-action`, `--glass-on-action` | #e8892b | #eb9947 | 操作状態・ドラッグ中の文字4.5:1 |
| Los Angeles '92 | dark | `--color-sub-text` | #9b5fc0 | #a570c7 | 通常面の文字4.5:1 |
| Los Angeles '92 | dark | `--color-outline`, `--glass-outline` | #3a332b | #756757 | 操作に必要な境界3:1 |
| Los Angeles '92 | dark | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #756757 | #847462 | 未選択スイッチのつまみ。ホバー時 3.28:1、フォーカス・押下時 3.03:1 |
| Los Angeles '92 | dark | `--color-on-secondary-container` | #3fa34d | #41a84f | コンテナー文字・操作状態4.5:1 |
| Los Angeles '92 | dark | `--color-on-tertiary-container` | #9b5fc0 | #af7fcc | コンテナー文字・操作状態4.5:1 |
| Los Angeles '92 | dark | `--color-warning` | #9b5fc0 | #a570c7 | 警告文字4.5:1 |
| Los Angeles '92 | dark | `--theme-logo-start` | #e8892b | #ea9641 | グラデーション全体の文字4.5:1を保つ余裕 |
| Los Angeles '92 | dark | `--theme-logo-end` | #3fa34d | #56be64 | グラデーション全体の文字4.5:1を保つ余裕 |
| San Francisco Fog | light | `--color-on-surface-variant`, `--color-on-disabled`, `--glass-on-surface-variant` | #5c7180 | #4b5c69 | 補助文字・無効状態・操作状態で4.5:1 |
| San Francisco Fog | light | `--color-action`, `--glass-on-action` | #3f6b80 | #385f71 | 操作状態・ドラッグ中の文字4.5:1 |
| San Francisco Fog | light | `--color-sub-text` | #b87a14 | #976410 | 通常面の文字4.5:1 |
| San Francisco Fog | light | `--color-outline`, `--glass-outline` | #cbd8de | #6d91a2 | 操作に必要な境界3:1 |
| San Francisco Fog | light | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #6d91a2 | #648b9d | 未選択スイッチのつまみ。ホバー時 3.21:1、フォーカス・押下時 3.03:1 |
| San Francisco Fog | light | `--color-on-primary-container` | #3f6b80 | #385f72 | コンテナー文字・操作状態4.5:1 |
| San Francisco Fog | light | `--color-on-secondary-container` | #c0392b | #a13024 | コンテナー文字・操作状態4.5:1 |
| San Francisco Fog | light | `--color-on-tertiary-container` | #b87a14 | #7e530e | コンテナー文字・操作状態4.5:1 |
| San Francisco Fog | light | `--color-warning` | #b87a14 | #976410 | 警告文字4.5:1 |
| San Francisco Fog | light | `--theme-logo-start` | #3f6b80 | #335667 | グラデーション全体の文字4.5:1を保つ余裕 |
| San Francisco Fog | light | `--theme-logo-end` | #c0392b | #962c22 | グラデーション全体の文字4.5:1を保つ余裕 |
| San Francisco Fog | dark | `--color-on-surface-variant`, `--color-on-disabled`, `--glass-on-surface-variant` | #94a7b3 | #a9b9c2 | 補助文字・無効状態・操作状態で4.5:1 |
| San Francisco Fog | dark | `--color-action`, `--glass-on-action` | #7fa3b5 | #a0bbc8 | 操作状態・ドラッグ中の文字4.5:1 |
| San Francisco Fog | dark | `--color-accent-text`, `--color-chart-peer` | #e0533f | #e46958 | 文字4.5:1、グラフの識別 |
| San Francisco Fog | dark | `--color-outline`, `--glass-outline` | #33434e | #597588 | 操作に必要な境界3:1 |
| San Francisco Fog | dark | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #597588 | #65859a | 未選択スイッチのつまみ。ホバー時 3.31:1、フォーカス・押下時 3.04:1 |
| San Francisco Fog | dark | `--color-on-primary-container` | #7fa3b5 | #83a6b7 | コンテナー文字・操作状態4.5:1 |
| San Francisco Fog | dark | `--color-on-secondary-container` | #e0533f | #e77969 | コンテナー文字・操作状態4.5:1 |
| San Francisco Fog | dark | `--theme-logo-start` | #7fa3b5 | #9cb8c6 | グラデーション全体の文字4.5:1を保つ余裕 |
| San Francisco Fog | dark | `--theme-logo-end` | #e0533f | #eea094 | グラデーション全体の文字4.5:1を保つ余裕 |
| Las Vegas Jackpot | light | `--color-on-surface-variant`, `--color-on-disabled`, `--glass-on-surface-variant` | #766a54 | #655b48 | 補助文字・無効状態・操作状態で4.5:1 |
| Las Vegas Jackpot | light | `--color-primary-text` | #9a6f00 | #956c00 | 通常面の文字4.5:1 |
| Las Vegas Jackpot | light | `--color-action`, `--glass-on-action` | #9a6f00 | #785600 | 操作状態・ドラッグ中の文字4.5:1 |
| Las Vegas Jackpot | light | `--color-outline`, `--glass-outline` | #ebd9a8 | #b18c29 | 操作に必要な境界3:1 |
| Las Vegas Jackpot | light | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #b18c29 | #a48126 | 未選択スイッチのつまみ。ホバー時 3.23:1、フォーカス・押下時 3.05:1 |
| Las Vegas Jackpot | light | `--color-on-primary-container` | #9a6f00 | #7c5900 | コンテナー文字・操作状態4.5:1 |
| Las Vegas Jackpot | light | `--color-on-secondary-container` | #c81e1e | #b21b1b | コンテナー文字・操作状態4.5:1 |
| Las Vegas Jackpot | light | `--color-on-tertiary-container` | #17794a | #146c42 | コンテナー文字・操作状態4.5:1 |
| Las Vegas Jackpot | light | `--theme-logo-start` | #9a6f00 | #705000 | グラデーション全体の文字4.5:1を保つ余裕 |
| Las Vegas Jackpot | light | `--theme-logo-end` | #c81e1e | #a91919 | グラデーション全体の文字4.5:1を保つ余裕 |
| Las Vegas Jackpot | dark | `--color-outline`, `--glass-outline` | #3d3222 | #766142 | 操作に必要な境界3:1 |
| Las Vegas Jackpot | dark | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #766142 | #856e4b | 未選択スイッチのつまみ。ホバー時 3.29:1、フォーカス・押下時 3.05:1 |
| Las Vegas Jackpot | dark | `--color-on-secondary-container` | #ff3b3b | #ff4242 | コンテナー文字・操作状態4.5:1 |
| Las Vegas Jackpot | dark | `--theme-logo-end` | #ff3b3b | #ff7a7a | グラデーション全体の文字4.5:1を保つ余裕 |
| Los Angeles Money | light | `--color-on-surface-variant`, `--color-on-disabled`, `--glass-on-surface-variant` | #5e676e | #535b62 | 補助文字・無効状態・操作状態で4.5:1 |
| Los Angeles Money | light | `--color-action`, `--glass-on-action` | #3d7a27 | #336520 | 操作状態・ドラッグ中の文字4.5:1 |
| Los Angeles Money | light | `--color-accent-text`, `--color-chart-peer` | #2579a0 | #25799f | 文字4.5:1、グラフの識別 |
| Los Angeles Money | light | `--color-sub-text` | #c4621a | #b15918 | 通常面の文字4.5:1 |
| Los Angeles Money | light | `--color-outline`, `--glass-outline` | #d3dccd | #7b966a | 操作に必要な境界3:1 |
| Los Angeles Money | light | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #7b966a | #748d63 | 未選択スイッチのつまみ。ホバー時 3.21:1、フォーカス・押下時 3.03:1 |
| Los Angeles Money | light | `--color-on-primary-container` | #3d7a27 | #356922 | コンテナー文字・操作状態4.5:1 |
| Los Angeles Money | light | `--color-on-secondary-container` | #2579a0 | #1e6384 | コンテナー文字・操作状態4.5:1 |
| Los Angeles Money | light | `--color-on-tertiary-container` | #c4621a | #934913 | コンテナー文字・操作状態4.5:1 |
| Los Angeles Money | light | `--color-warning` | #c4621a | #b15918 | 警告文字4.5:1 |
| Los Angeles Money | light | `--theme-logo-start` | #3d7a27 | #2f5e1e | グラデーション全体の文字4.5:1を保つ余裕 |
| Los Angeles Money | light | `--theme-logo-end` | #2579a0 | #1b5a77 | グラデーション全体の文字4.5:1を保つ余裕 |
| Los Angeles Money | dark | `--color-on-surface-variant`, `--color-on-disabled`, `--glass-on-surface-variant` | #a3abb2 | #b2b9be | 補助文字・無効状態・操作状態で4.5:1 |
| Los Angeles Money | dark | `--color-action`, `--glass-on-action` | #6db84f | #8bc773 | 操作状態・ドラッグ中の文字4.5:1 |
| Los Angeles Money | dark | `--color-outline`, `--glass-outline` | #363c42 | #65707b | 操作に必要な境界3:1 |
| Los Angeles Money | dark | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #65707b | #73808c | 未選択スイッチのつまみ。ホバー時 3.33:1、フォーカス・押下時 3.05:1 |
| Los Angeles Money | dark | `--theme-logo-start` | #6db84f | #7fc164 | グラデーション全体の文字4.5:1を保つ余裕 |
| Los Angeles Money | dark | `--theme-logo-end` | #65b4d4 | #70bad7 | グラデーション全体の文字4.5:1を保つ余裕 |
| Miami Sunset | light | `--color-on-surface-variant`, `--color-on-disabled`, `--glass-on-surface-variant` | #7d5f8a | #6a5175 | 補助文字・無効状態・操作状態で4.5:1 |
| Miami Sunset | light | `--color-action`, `--glass-on-action` | #c81e70 | #ab1a60 | 操作状態・ドラッグ中の文字4.5:1 |
| Miami Sunset | light | `--color-sub-text` | #d96a12 | #b2570f | 通常面の文字4.5:1 |
| Miami Sunset | light | `--color-outline`, `--glass-outline` | #f7cdb8 | #e76829 | 操作に必要な境界3:1 |
| Miami Sunset | light | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #e76829 | #e15c19 | 未選択スイッチのつまみ。ホバー時 3.21:1、フォーカス・押下時 3.03:1 |
| Miami Sunset | light | `--color-on-primary-container` | #c81e70 | #a9195f | コンテナー文字・操作状態4.5:1 |
| Miami Sunset | light | `--color-on-tertiary-container` | #d96a12 | #94480c | コンテナー文字・操作状態4.5:1 |
| Miami Sunset | light | `--color-warning` | #d96a12 | #b2570f | 警告文字4.5:1 |
| Miami Sunset | light | `--theme-logo-start` | #c81e70 | #9f1859 | グラデーション全体の文字4.5:1を保つ余裕 |
| Miami Sunset | dark | `--color-primary-text` | #f0338d | #f13e93 | 通常面の文字4.5:1 |
| Miami Sunset | dark | `--color-action`, `--glass-on-action` | #f0338d | #f78cbe | 操作状態・ドラッグ中の文字4.5:1 |
| Miami Sunset | dark | `--color-outline`, `--glass-outline` | #44246e | #834fc6 | 操作に必要な境界3:1 |
| Miami Sunset | dark | `--color-switch-thumb-unchecked-hover`, `--color-switch-thumb-unchecked-active` | #834fc6 | #8f61cc | 未選択スイッチのつまみ。ホバー時 3.28:1、フォーカス・押下時 3.03:1 |
| Miami Sunset | dark | `--color-on-primary-container` | #f0338d | #f359a2 | コンテナー文字・操作状態4.5:1 |
| Miami Sunset | dark | `--theme-logo-start` | #f0338d | #f687bc | グラデーション全体の文字4.5:1を保つ余裕 |

## Mint Night と Peach Sky

| テーマと外観 | 背景 | 面 | primary | secondary | accent (tertiary) |
|---|---|---|---|---|---|
| Mint Night light | #f4f7f5 | #ffffff | #18a862 | #5e6662 | #0e7a55 |
| Mint Night dark | #111413 | #1a1e1c | #24d17f | #aeb5b1 | #a7e8c9 |
| Peach Sky light | #fff7f2 | #ffffff | #e0609a | #4a6cf0 | #e8794a |
| Peach Sky dark | #141218 | #1e1b22 | #f984b6 | #7c95ff | #ff9a6b |

Mint Night のカスタム作成時の初期値はアクセント #18A862、面 #1A1E1C。ロゴには Archivo Black の字形を使い、色はアクション用の緑に揃える。再生、いいね、選択中の操作には緑を使い、通常面と選択済み操作のコンテナーは灰色寄りにする。

Peach Sky の初期値はアクセント #E0609A、面 #1E1B22。ロゴには Rubik Mono One の字形を使う。ロゴと popup・パネル・ミニプレーヤー・ダッシュボードのプレーヤーバーにある主再生／一時停止ボタンは、ライト・ダークとも左上から右下へ #FF9A6B → #F984B6 → #5A7BFF。再生アイコンとライトのロゴの縁取りには #141218 を使う。この色と3色の最小比は 5.06:1。透過の軽減・高コントラスト・強制カラー時は単色の primary に切り替える。強制カラー時はロゴとボタンの境界にシステムの CanvasText を使う。

「同じ」は対応する指定色を使用する。選択中の Mint Night の文字色は primary コンテナー上の文字色を使う。ライトの指定 primary で塗った操作には `--color-outline` の境界を付ける。文字は状態を含め 4.5:1、必要な境界は 3:1 で検査する。

| 派生トークン | Mint Night light | Mint Night dark | Peach Sky light | Peach Sky dark |
|---|---|---|---|---|
| `--color-primary-text`、`--color-focus` | #18a862 → #107243 | 同じ | #e0609a → #d22976 | 同じ |
| `--color-action`、`--glass-on-action` | #18a862 → #0d5833 | 同じ | #e0609a → #aa215f | 同じ |
| `--color-accent-text`、`--color-chart-peer` | 同じ | 同じ | #4a6cf0 → #1944ec | 同じ |
| `--color-sub-text` | #0e7a55 → #0d714f | 同じ | #e8794a → #b54617 | 同じ |
| `--color-on-primary-container` | #18a862 → #0e6138 | 同じ | #e0609a → #ac2160 | 同じ |
| `--color-on-secondary-container` | #5e6662 → #535a57 | 同じ | #4a6cf0 → #133de0 | 同じ |
| `--color-on-tertiary-container` | #0e7a55 → #0b5f42 | 同じ | #e8794a → #a13e14 | 同じ |
| `--color-on-surface-variant`、`--color-on-disabled`、`--glass-on-surface-variant` | #5e6662 → #4f5653 | 同じ | #5e5261 | #b8adbf |
| `--color-outline`、`--glass-outline` | #d4dad7 → #737875 | #353c38 → #707773 | #e5d9df → #827682 | #403847 → #79707e |
| `--color-switch-thumb-unchecked-active`（未選択スイッチのフォーカス・押下時） | — | #707773 → #717874（3.03:1） | — | #79707e → #7c7281（3.03:1） |
| `--color-on-primary` | #000000 | #000000 | #141218 | #141218 |

## エラーの区別

Las Vegas Jackpot と San Francisco Fog は紫系、Miami Neon と Los Angeles Money はそれぞれ青系とマゼンタ系、Los Angeles 92 と Miami Sunset はシアン系、New York Concrete はマゼンタ系、Mint Night は赤系、Peach Sky は緑系を選ぶ。各テーマの primary・secondary・accent と色相を離し、文字と境界の既存の表示も併用する。エラー文字は操作状態を含めて4.5:1を満たすまで明度を補正する。

| テーマ | 外観 | error / error-action |
|---|---|---|
| miami-neon-86 | light | #303db0 |
| miami-neon-86 | dark | #9daaff |
| new-york-concrete | light | #9e206f |
| new-york-concrete | dark | #fba1d8 |
| los-angeles-92 | light | #006171 |
| los-angeles-92 | dark | #56dae8 |
| san-francisco-fog | light | #6330a2 |
| san-francisco-fog | dark | #cea5ff |
| las-vegas-jackpot | light | #6330a2 |
| las-vegas-jackpot | dark | #c28fff |
| los-angeles-money | light | #9e206f |
| los-angeles-money | dark | #fa98d5 |
| miami-sunset | light | #006376 |
| miami-sunset | dark | #62dbe9 |
| mint-night | light | #9a273b |
| mint-night | dark | #ffa1ad |
| peach-sky | light | #006447 |
| peach-sky | dark | #69d4ae |
