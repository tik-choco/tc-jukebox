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

# 開発版をビルドしてブラウザの導入画面を開きます
install browser="chrome":
    node -e "if (!require('node:fs').existsSync('node_modules')) require('node:child_process').execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci'], { stdio: 'inherit', shell: process.platform === 'win32' })"
    node scripts/build.mjs --dev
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
