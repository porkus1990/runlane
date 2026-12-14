.PHONY: install dev test build lint typecheck e2e docker

LOCK := flock /tmp/flutter-build.lock

install:
	pnpm install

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

docker:
	$(LOCK) docker compose build
