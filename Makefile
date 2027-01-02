# ツールチェーンの解決。
# ローカル開発機は PATH に無い (/usr/bin/node は v20、bun は ~/.bun/bin)。
# CI では PATH 上のものをそのまま使う。どちらでも動くよう両対応にする。
NVM  := if [ -s "$$HOME/.nvm/nvm.sh" ]; then . "$$HOME/.nvm/nvm.sh"; nvm use 22 >/dev/null; fi;
BUN   = $$([ -x "$$HOME/.bun/bin/bun" ] && echo "$$HOME/.bun/bin/bun" || command -v bun)
# 動かす機械に合わせる。ほかの機械向けは make build BUN_TARGET=bun-linux-arm64
BUN_TARGET ?= bun-linux-$(if $(filter aarch64 arm64,$(shell uname -m)),arm64,x64)
CORPUS ?= packages/server/src/samples

.PHONY: install lint test e2e roundtrip gate build desktop-app desktop desktop-e2e install-cli serve serve-ui fmt clean

install:
	$(NVM) npm install

lint:
	$(NVM) npx tsc -p packages/shared --noEmit
	$(NVM) npx tsc -p packages/features --noEmit
	$(NVM) npx tsc -p packages/server --noEmit
	$(NVM) npx tsc -p packages/ui --noEmit
	$(NVM) npx tsc -p packages/cli --noEmit
	$(NVM) npx tsc -p e2e --noEmit

## 不変条件 2 の gate (1): packages/shared のプロセッサ単体
roundtrip:
	$(BUN) run scripts/roundtrip-check.ts $(CORPUS)

## 不変条件 2 の gate (2): Milkdown 実体 + 書き手の収束、および vault の各種検証
test:
	$(NVM) npx vitest run

## 本物のブラウザ (入っている Chrome) で主要な操作を確かめる。1 件ずつ一時 vault とサーバーを起こす
## 絞るとき: make e2e ARGS='-g リネーム'
e2e:
	$(NVM) npx playwright test $(ARGS)

## CI が回すゲート一式 (CI はこのあと make e2e も回す)
gate: lint roundtrip test

## 本番ビルド: プラグインは静的登録。動的 import を持ち込まないこと
## dist/ の loamium-server は、隣の dist/ui を画面として配る
build:
	$(NVM) npm run build -w @loamium/ui -- --outDir ../../dist/ui --emptyOutDir --logLevel warn
	$(BUN) build --compile --target=$(BUN_TARGET) ./packages/server/src/index.ts --outfile dist/loamium-server
	$(BUN) build --compile --target=$(BUN_TARGET) ./packages/cli/src/index.ts --outfile dist/loamium

## デスクトップ版の本体。依存 (Electron) は重いので desktop/ の中だけに入れ、ほかの gate には要らない
desktop-app:
	cd desktop && $(NVM) [ -d node_modules ] || npm ci
	cd desktop && $(NVM) npx --prefix .. tsc -p . --noEmit
	$(BUN) build --target=node --format=esm --external electron ./desktop/src/main.ts --outfile desktop/build/main.js
	$(BUN) build --target=node --format=cjs --external electron ./desktop/src/preload.ts --outfile desktop/build/preload.cjs

## 動かす機械向けのデスクトップ版を dist/desktop/ に作る。インストーラにせず試すなら DESKTOP_ARGS=--dir
desktop: build desktop-app
	cd desktop && $(NVM) npx electron-builder $(DESKTOP_ARGS)

## 詰めたデスクトップ版を本当に起こして確かめる (先に make desktop)。画面の無い機械では xvfb-run を前に付ける
desktop-e2e:
	$(NVM) npx playwright test -c desktop/playwright.config.ts $(ARGS)

## ビルドした loamium と、Claude Code 用の Skill を、このユーザーが使えるようにする。更新したあとも同じ手順
install-cli: build
	install -D -m 755 dist/loamium $(HOME)/.local/bin/loamium
	install -D -m 644 skill/SKILL.md $(HOME)/.claude/skills/loamium/SKILL.md

serve:
	LOAMIUM_VAULT=./dev-vault PORT=$${PORT:-$$(portman lease --name loamium 2>/dev/null || echo 8200)} $(BUN) run packages/server/src/index.ts

## UI 開発サーバ (別ターミナルで make serve と併用する)
serve-ui:
	cd packages/ui && $(NVM) UI_PORT=$${UI_PORT:-5199} PORT=$${PORT:-8200} npx vite

## vault 全体を正規形へ揃える (ADR-0035 の「初回の正規化コミット」)
fmt:
	$(BUN) run packages/cli/src/index.ts fmt $(ARGS)

clean:
	rm -rf dist
