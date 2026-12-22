#!/bin/sh
set -eu
[ "$#" -eq 1 ] || { echo 'Usage: package.sh NEW_OUTPUT_DIRECTORY' >&2; exit 2; }
output=$(realpath -m "$1")
root=$(git rev-parse --show-toplevel)
cd "$root"
case "$output/" in "$root/"*) echo 'Use an output directory outside the checkout.' >&2; exit 2 ;; esac
[ -z "$(git status --porcelain --untracked-files=all)" ] || {
  echo 'Use a clean checkout of the candidate revision.' >&2
  exit 1
}
revision=$(git rev-parse HEAD)
version=$(node -p "require('./apps/server/package.json').version")
image=$(node deploy/alpha/release-check.mjs tag "$version" "$revision")
mkdir -m 700 "$output"
context=$(mktemp -d)
container=
cleanup() {
  if [ -n "$container" ]; then docker rm -fv "$container" >/dev/null; fi
  python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$context"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
git archive --format=tar --output="$context/source.tar" "$revision"
mkdir "$context/source"
tar -xf "$context/source.tar" -C "$context/source"
flock /tmp/flutter-build.lock docker build --build-arg "WERKBANK_VERSION=$version" \
  --build-arg "WERKBANK_REVISION=$revision" --tag "$image" "$context/source"
container=$(docker create --network none --env WERKBANK_EMBEDDED_RUNNER=0 "$image")
docker start "$container" >/dev/null
tries=0
while [ "$(docker inspect --format '{{.State.Health.Status}}' "$container")" != healthy ]; do
  tries=$((tries+1))
  [ "$tries" -lt 60 ] || { echo 'Image did not become healthy' >&2; exit 1; }
  [ "$(docker inspect --format '{{.State.Running}}' "$container")" = true ]
  sleep 2
done
docker exec "$container" node --input-type=module -e '
  import assert from "node:assert/strict";
  assert.notEqual(process.getuid(),0);
  const base="http://127.0.0.1:4317";
  const page=await fetch(base,{headers:{Accept:"text/html"}});
  assert.equal(page.status,200);
  assert.match(await page.text(),/<!doctype html>/i);
  const {VERSION,REVISION}=await import("./apps/server/src/version.ts");
  assert.deepEqual([VERSION,REVISION],process.argv.slice(1));
  const {execFileSync}=await import("node:child_process");
  const {RUNNER_VERSION}=await import("./packages/runner-core/src/version.ts");
  const runner="apps/runner/dist/werkbank-runner.mjs";
  assert.equal(execFileSync(process.execPath,[runner,"--version"],{encoding:"utf8"}).trim(),RUNNER_VERSION);
' "$version" "$revision"
docker cp "$container:/app/apps/runner/dist/werkbank-runner.mjs" "$output/werkbank-runner.mjs"
docker cp "$container:/app/deploy/enterprise/runner-account.sh" "$output/runner-account.sh"
(cd "$context"; node "$output/werkbank-runner.mjs" runner --help >/dev/null)
docker image save --output "$output/werkbank-image.tar" "$image"
platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")
node deploy/alpha/release-check.mjs write "$output" "$version" "$revision" "$platform"
node deploy/alpha/release-check.mjs verify "$output" "$version" "$revision"
