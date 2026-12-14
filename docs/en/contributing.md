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
make lint
make build
pnpm exec playwright install chromium
make e2e
```

The browser tests use port 4318 by default and clear their fixture directories `data/e2e` and `data/e2e-projects`. Keep your own data elsewhere.
