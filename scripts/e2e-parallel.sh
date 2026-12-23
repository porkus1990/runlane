#!/bin/sh
# Browser tests in independent parts, each with its own server, port and data directory.
# Usage: scripts/e2e-parallel.sh [parts]; run under the build lock (make e2e-parallel).
set -u
parts=${1:-3}
pnpm build >/dev/null || exit 1
mkdir -p test-results
pids=''
i=1
while [ "$i" -le "$parts" ]; do
  E2E_PORT=$((4330 + i)) E2E_DATA="data/e2e-part$i" E2E_OUTPUT="test-results/part$i" \
    E2E_SKIP_BUILD=1 pnpm exec playwright test --max-failures=8 --shard="$i/$parts" >"test-results/part$i.log" 2>&1 &
  pids="$pids $!"
  i=$((i + 1))
done
status=0
for pid in $pids; do wait "$pid" || status=1; done
grep -hE '^ +[0-9]+ (passed|failed|flaky|skipped|did not run)|✘' test-results/part*.log
exit $status
