set windows-shell := ["powershell.exe", "-NoLogo", "-NoProfile", "-Command"]

npm := if os() == "windows" { "npm.cmd" } else { "npm" }

# 利用できるコマンドを表示します
default:
    just --list

# 開発用の依存パッケージを準備します
setup:
    {{npm}} ci

# 本番版を dist にビルドします
build:
    {{npm}} run build

# 開発版を dist-dev にビルドします
dev:
    node scripts/build.mjs --dev

# 実 Chrome で YouTube の動画間遷移とミニプレーヤーを検証します
repro-youtube-spa: dev
    node scripts/repro-youtube-spa.mjs

# 拡張の固定再生タブからユーザー操作で別動画へ遷移するケース
repro-youtube-player-tab: dev
    node scripts/repro-youtube-spa.mjs --player-tab

# 開発版をビルドして Chrome / Edge / Brave の導入画面を開きます (just install brave)
install browser="chrome":
    node -e "if (!require('node:fs').existsSync('node_modules')) require('node:child_process').execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci'], { stdio: 'inherit', shell: process.platform === 'win32' })"
    node scripts/build.mjs --dev
    node scripts/install-dev.mjs "{{browser}}"

# #23 の比較用: リレー一覧の取得を mistseed の既定 (nostr_auto) に任せた開発版を入れます
install-relay-library browser="chrome":
    node -e "if (!require('node:fs').existsSync('node_modules')) require('node:child_process').execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci'], { stdio: 'inherit', shell: process.platform === 'win32' })"
    node scripts/build.mjs --dev --relay-library
    node scripts/install-dev.mjs "{{browser}}"

# 開発版を監視ビルドして拡張機能を自動で再読み込みします
watch:
    node scripts/build.mjs --dev --watch

# テストを実行します
test:
    {{npm}} test

# TypeScript の型を検査します
typecheck:
    {{npm}} run typecheck

# 型検査とテストと本番ビルドを順に実行します
check: typecheck test build

# dist と dist-dev を削除します
clean:
    node -e "for (const directory of ['dist', 'dist-dev']) require('node:fs').rmSync(directory, { recursive: true, force: true })"

# リリースのバージョンをまとめて更新します
version $bump:
    node scripts/version.mjs {{if os() == "windows" { "$env:bump" } else { '"$bump"' }}}

# 本番版をビルドし ZIP と SHA-256 を作成します
package:
    node scripts/package.mjs

# Chrome ウェブストアへ提出する前に成果物を検査します
release-check:
    node scripts/release-check.mjs

# Chrome ウェブストアの審査と公開状況を取得します
cws-status:
    node scripts/cws.mjs status

# confirm=yes を指定すると ZIP をアップロードします
cws-upload confirm="":
    node scripts/cws.mjs upload {{if confirm == "confirm=yes" { "--confirm" } else { "" }}}

# confirm=yes を指定すると審査へ提出します
cws-publish confirm="":
    node scripts/cws.mjs publish {{if confirm == "confirm=yes" { "--confirm" } else { "" }}}
