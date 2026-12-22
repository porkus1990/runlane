#!/usr/bin/env bash
# Feed a short-lived, project-bound runner token on stdin. The network must be provisioned first.
set -euo pipefail
: "${RUNLANE_NETWORK:?Supply a dedicated Docker network}"
: "${WERKBANK_SERVER:?Supply the server URL}"
: "${RUNLANE_WORKER_IMAGE:?Supply an approved worker image}"
case "$RUNLANE_NETWORK" in host|bridge|default|container:*|none) echo 'Dedicated network required' >&2; exit 2;; esac
[[ $(docker network inspect --format '{{.Driver}}' "$RUNLANE_NETWORK") == bridge ]] || {
  echo 'A dedicated bridge network is required' >&2
  exit 2
}
if [[ $WERKBANK_SERVER != https://* ]]; then
  [[ $WERKBANK_SERVER == http://* && $(docker network inspect --format '{{.Internal}}' "$RUNLANE_NETWORK") == true ]] || exit 2
fi
exec docker run --rm -i --network "$RUNLANE_NETWORK" --read-only --cap-drop ALL \
  --user 1000:1000 --ipc private --security-opt no-new-privileges --pids-limit 256 --memory 2g --cpus 2 \
  --tmpfs /work:rw,nosuid,nodev,size=1024m,uid=1000,gid=1000,mode=700 \
  --tmpfs /tmp:rw,nosuid,nodev,size=256m,mode=1777 \
  --env WERKBANK_SERVER --env WERKBANK_FAKE_EXECUTOR="${WERKBANK_FAKE_EXECUTOR:-0}" \
  "$RUNLANE_WORKER_IMAGE"
