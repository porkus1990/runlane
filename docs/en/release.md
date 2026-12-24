# Release process

[Deutsch](../release.md) · [Upgrading and rollback](upgrade.md) · [Contributing and CI](contributing.md)

A release is a tag `v<version>` on a commit that is contained in `main`. The
[`release.yml`](../../.github/workflows/release.yml) workflow checks, builds, scans and creates a **draft**. **Only the
maintainer publishes it**, by hand. The workflow never runs for pull requests or branches and needs no secrets except
the automatic `GITHUB_TOKEN`.

## Steps

1. **Bump the version:** set `version` in the root `package.json` and in `apps/server/package.json` (without `v`, for
   example `0.2.0` or `0.2.0-alpha.1`), then regenerate the OpenAPI document (`pnpm openapi:generate`). `release:check`
   compares both; the version ends up in the image label `org.opencontainers.image.version`.
2. **Finish the changelog:** rename the section in `CHANGELOG.md` and `docs/en/changelog.md` to `## <version>` or
   `## <version> – YYYY-MM-DD` (no longer "in development") and list new features, environment variables, migrations and
   steps needed when updating. Rules below.
3. **Check locally:** `pnpm install --frozen-lockfile && pnpm build && pnpm release:check <version>`. The script checks
   the version, the changelog section, migrations (forward only, also against the previous release tag), an unchanged
   lockfile, a clean working tree, and secrets in tracked files and in the runner bundle. Everything must show `ok`.
   Also run the usual checks (`pnpm typecheck && pnpm lint && pnpm test && pnpm e2e`).
4. **Land the change on `main`** (pull request, review, merge). The release commit must be contained in `main`;
   otherwise the workflow stops.
5. **Tag and push:** `git tag -s v<version> -m "v<version>"` (signed if a key is set up, otherwise `-a`) and
   `git push origin v<version>`. This triggers the workflow. The tag must be exactly `v` plus the version in `package.json`.
6. **Watch the run:** "Actions" tab, workflow "Release". Jobs: `checks` (types, lint, workflow, license and bundle
   guards, tests with coverage, build, `release-check`), `build` (both images, Trivy, SBOM, `SHA256SUMS`), `publish`
   (only with `RELEASE_PUBLISH=true`), `release` (draft).
7. **Review the draft:** under "Releases" a draft appears with the changelog text, image references, verification hints,
   rollback notes and the files `runlane-runner.mjs`, `server.spdx.json`, `worker.spdx.json`, `SHA256SUMS`. A version
   containing `-` is marked as a pre-release. Run `sha256sum -c SHA256SUMS`, read the text, try the verification below.
8. **Publish:** publish the draft by hand ("Publish release"). Only then is it visible to users.

## Dry run and real publishing

The default is a **dry run**: images are built, scanned and kept as workflow artifacts (`release-images`,
`release-assets`, 7 days); nothing is pushed to a registry, and there is no signature or attestation. The draft says
so explicitly. To publish for real, the maintainer sets the repository variable `RELEASE_PUBLISH` to `true` (Settings →
Secrets and variables → Actions → Variables). The `publish` job then pushes exactly the scanned image files (no rebuild) to
`ghcr.io/<owner>/<repo>` (server) and `ghcr.io/<owner>/<repo>-worker` (worker) with the tag `<version>`, signs both keyless
with cosign (the workflow's OIDC identity, entry in the public Rekor log), creates provenance attestations (SLSA, via
`actions/attest`) and SBOM attestations, and attests the release files through `SHA256SUMS`. There is deliberately no
`latest` tag: use the version or the digest.

For the maintainer to turn this on, these settings are needed (the workflow creates none of them):

- Repository variable `RELEASE_PUBLISH=true` (only for the duration of a real release; remove it otherwise).
- Workflow permissions: Settings → Actions → General → Workflow permissions stays "Read repository contents"; the needed
  rights are set per job in `release.yml` (`packages: write`, `id-token: write`, `attestations: write` only in `publish`;
  `contents: write` only in `release`).
- Packages: the GHCR packages `<repo>` and `<repo>-worker` are created by the first push; then in "Package settings" link
  them to the repository, set the visibility (public) and give the repository write access via "Actions".
- Tag protection: a ruleset for `v*` tags so that only maintainers can create them, with deletion and moving forbidden.
- Branch protection for `main` (pull request, review, required "CI" status) so only checked code gets tagged.
- Optional: an environment `release` with required reviewers, added to the workflow, if a second pair of eyes is wanted
  before the push.

Honest limits: **`linux/amd64` only.** The images contain native modules (`better-sqlite3`, `argon2`); an arm64 build
under emulation is neither tested nor reliable on hosted runners. If you need arm64, build from source
(`docker compose up --build`). `release.yml` could not be run in GitHub during development; the first run should be a
dry run with a pre-release version. A signature and provenance say **who built it and from what**, not that the code is free of defects.

## Verification by users

Only present for a real release (`RELEASE_PUBLISH=true`). The `<digest>` is in the release text.

```sh
# Provenance (GitHub attestation)
gh attestation verify oci://ghcr.io/<owner>/<repo>@sha256:<digest> --repo <owner>/<repo>

# Signature (cosign, keyless)
cosign verify ghcr.io/<owner>/<repo>@sha256:<digest> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/<owner>/<repo>/\.github/workflows/release\.yml@refs/tags/v'

# Release files
sha256sum -c SHA256SUMS
gh attestation verify runlane-runner.mjs --repo <owner>/<repo>
```

Then use the image **by digest** (`image: ghcr.io/<owner>/<repo>@sha256:<digest>`), not by the movable tag. These
commands have not been run against a real release (none exists yet); the options come from `gh attestation verify --help`
and the cosign documentation.

## Withdrawing a release

- **Draft not yet published:** delete the draft, delete the tag (`git push --delete origin v<version>`,
  `git tag -d v<version>`), fix the problem, tag the corrected commit. Never move a tag to another commit.
- **Already published:** do not overwrite. Downgrade it to a pre-release or delete it and mention it in the changelog of
  the next version; delete the package version in GHCR (Package settings) if it is harmful; publish a corrected version.
  Users who already updated roll back as in [Upgrading and rollback](upgrade.md): stop the server and restore the
  previous image together with the pre-update backup. **Database migrations only move forward**; an older image will not
  start on a migrated database.
- **Security problem:** do not describe details in the release text or issues (E-05); work through the private report in
  [SECURITY.md](security.md) and ship the fix as the next version.

## Changelog format

- One heading per version: `## <version>` or `## <version> – YYYY-MM-DD` (en dash or hyphen), newest first. It must not
  say "in development" or similar before the release; `pnpm release:check` rejects that.
- Each version has a non-empty bulleted section, and the version appears exactly once.
- Each bullet: what changes for users or operators, new environment variables (`RUNLANE_*`, default, effect), whether
  there is a database migration, steps needed when updating, a link into the docs.
- No exploitation instructions and no list of unpatched weaknesses (E-05).
- German in `CHANGELOG.md`, English in `docs/en/changelog.md`, same sections.
