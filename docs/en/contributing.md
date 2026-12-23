# Contributing

[Deutsch](../../CONTRIBUTING.md) · [Security](security.md)

Use Node.js 22.18 or later and the pnpm version from `package.json`. On Linux and WSL, Make uses `flock` for shared build resources.

```sh
pnpm install --frozen-lockfile
make dev
```

Work on a branch and explain the use case, change and actual verification in your pull request. Use fictional data in screenshots, logs and examples. Provide your Runlane version, platform, runner type, steps, expected behavior and actual behavior for a bug report.

```sh
make typecheck
make test
make coverage
make lint
make build
pnpm exec playwright install chromium
make e2e
```

`make coverage` (`pnpm test:coverage`) runs the tests with v8 coverage, writes the report to `coverage/` (not versioned) and fails below the minimums in `vitest.config.ts` (lines 72, statements 70, functions 58, branches 59 percent). The values are the baseline minus 1 percentage point and are only ever raised. CI calls `pnpm test:coverage` and uploads `coverage/lcov.info` and `coverage/coverage-summary.json` as the `coverage` artifact.

## CI overview

Workflows live in `.github/workflows/`; every action is pinned to a full commit SHA (`node scripts/check-workflows.mjs` enforces this, plus permissions and no `pull_request_target`). Only `pull_request`; no secrets for pull request code.

| Workflow / job | Checks |
|---|---|
| `ci.yml` / `check` | `pnpm audit --prod`, types, lint, workflow guard, **license check** (`pnpm check:licenses`), tests with coverage thresholds, build, **bundle size** (`pnpm check:bundle`), **backup and restore test** with signature verification (`deploy/enterprise/check-backup.sh`, needs `gpg`), browser tests |
| `ci.yml` / `docker` | build the image, **hardened start** (read-only root file system, tmpfs, limits, anonymous `/ready` shows the status only; `deploy/enterprise/check-hardened.sh`), one-shot worker, Trivy, **upgrade from the last release** (`deploy/enterprise/check-upgrade.sh`) |
| `ci.yml` / `codeql`, `secrets` | CodeQL and secret scan |
| `nightly.yml` | daily and manual: tests three times in random order (`--sequence.shuffle`), artifact `nightly-stability` with `summary.md` (list of unstable tests); load test placeholder that runs once `scripts/load-test.mjs` exists |
| `real-services.yml` | nightly and manual, **only if** the repository variable `RUN_REAL_SERVICE_TESTS` is `true` (otherwise shown as skipped); runs `*.real.test.ts` against real services, never on `pull_request`; artifact `real-services-result` |
| `nightly.yml` | daily and manual: tests three times in random order (`--sequence.shuffle`), artifact `nightly-stability` with `summary.md` (list of unstable tests); load test `pnpm load:test` with artifact `nightly-load` (report, warnings instead of failures; locally: `make load`, see [Operations](operations.md#load-test)) |
| `alpha.yml` | candidate with SBOM and provenance (manual) |
| `release.yml` | only on push of a `v*.*.*` tag: checks, build and scan images, draft; publishing only with `RELEASE_PUBLISH=true`, see [Release process](release.md) |

**Tests with real services (`*.real.test.ts`):** they need a logged-in or key-authenticated `claude` and cost a few cents; without the switch they are skipped. Locally: `RUNLANE_REAL_CLAUDE=1 pnpm exec vitest run real` (the old name `WERKBANK_REAL_CLAUDE` still works as a deprecated alias). Further real services follow the pattern `RUNLANE_REAL_<SERVICE>=1`. They are read only through `readEnv`. Tests never print keys. On GitHub the maintainer enables the nightly run with the repository variables `RUN_REAL_SERVICE_TESTS=true` and `RUNLANE_CLAUDE_CLI_VERSION` (version of the `claude` CLI) and the secret `RUNLANE_TEST_ANTHROPIC_KEY` (a test account with a spending limit, never a production key).

**Licenses:** MIT, MIT-0, Apache-2.0, BSD-2/3-Clause, ISC, 0BSD, CC0-1.0, Unlicense, BlueOak-1.0.0 and Python-2.0 are allowed for runtime dependencies; (A/L)GPL and similar are forbidden. Exceptions (for example MPL-2.0) are listed with a reason in `scripts/license-exceptions.json`.

**Upgrade test:** `UPGRADE_FROM_REF` (repository variable or environment) names the tag or commit of the release to upgrade from; empty means the newest `v*` tag, otherwise the Alpha 1 commit. Locally: `UPGRADE_FROM_REF=v0.1.0-alpha.1 RUNLANE_SERVER_IMAGE=runlane:local deploy/enterprise/check-upgrade.sh`. After each release, check that the script's seed step still matches the API of the starting release.

The browser tests use port 4318 by default and clear their fixture directories `data/e2e` and `data/e2e-projects`. Keep your own data elsewhere.

## New routes and permissions

Every new server route must be classified in `apps/server/src/auth/access.ts`: in one of the project-role lists (read, develop, manage, review), with `config: { ownerOnly: true }` or `{ sessionOnly: true }`, or named as public or owner/global-token only, with a reason, in `apps/server/src/route-matrix.test.ts`. Without an entry `route-matrix.test.ts` fails, and the route stays closed to project-scoped accounts. The test also checks for every role that the response matches the classification.
