.PHONY: install hooks dev test build lint typecheck e2e e2e-parallel docker

LOCK := flock /tmp/flutter-build.lock

install: hooks
	pnpm install

hooks:
	git config core.hooksPath .githooks

dev:
	pnpm dev

typecheck:
	$(LOCK) pnpm typecheck

test:
	$(LOCK) pnpm test

lint:
	pnpm lint

build:
	$(LOCK) pnpm build

e2e:
	$(LOCK) pnpm e2e

e2e-parallel:
	$(LOCK) scripts/e2e-parallel.sh

docker:
	$(LOCK) docker compose build
