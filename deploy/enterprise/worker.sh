#!/usr/bin/env bash
# Feed a short-lived, project-bound runner token on stdin. The network must be provisioned first.
set -euo pipefail
: "${RUNLANE_NETWORK:?Supply a dedicated Docker network}"
: "${WERKBANK_SERVER:?Supply the server URL}"
: "${RUNLANE_WORKER_IMAGE:?Supply an approved worker image}"
if [[ ! $RUNLANE_WORKER_IMAGE =~ ^(sha256:|[a-zA-Z0-9._:/-]+@sha256:)[a-f0-9]{64}$ ]]; then
  echo 'Use a locally approved worker image pinned by SHA-256 digest' >&2
  exit 2
fi
cpus=${RUNLANE_WORKER_CPUS:-2}
memory=${RUNLANE_WORKER_MEMORY_MIB:-2048}
pids=${RUNLANE_WORKER_PIDS:-256}
disk=${RUNLANE_WORKER_DISK_MIB:-1024}
runtime=${RUNLANE_WORKER_RUNTIME_SECONDS:-3600}
for limit in "$cpus" "$memory" "$pids" "$disk" "$runtime"; do
  [[ $limit =~ ^[1-9][0-9]{0,5}$ ]] || { echo 'Worker limits must be positive integers' >&2; exit 2; }
done
case "$RUNLANE_NETWORK" in host|bridge|default|container:*|none) echo 'Dedicated network required' >&2; exit 2;; esac
[[ $(docker network inspect --format '{{.Driver}}' "$RUNLANE_NETWORK") == bridge ]] || {
  echo 'A dedicated bridge network is required' >&2
  exit 2
}
if [[ $WERKBANK_SERVER != https://* ]]; then
  [[ $WERKBANK_SERVER == http://* && $(docker network inspect --format '{{.Internal}}' "$RUNLANE_NETWORK") == true ]] || exit 2
fi
state=$(mktemp -d)
name="runlane-worker-${state##*/}"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  rmdir "$state"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
docker create --pull never --name "$name" -i --network "$RUNLANE_NETWORK" --read-only --cap-drop ALL \
  --init --log-driver none --user 1000:1000 --ipc private --security-opt no-new-privileges \
  --pids-limit "$pids" --memory "${memory}m" --cpus "$cpus" \
  --tmpfs "/work:rw,nosuid,nodev,size=${disk}m,uid=1000,gid=1000,mode=700" \
  --tmpfs /tmp:rw,nosuid,nodev,size=256m,mode=1777 \
  --env WERKBANK_SERVER --env WERKBANK_FAKE_EXECUTOR="${WERKBANK_FAKE_EXECUTOR:-0}" \
  "$RUNLANE_WORKER_IMAGE" >/dev/null
exec 3<&0
timeout --signal=TERM --kill-after=5 "${runtime}s" docker start --attach --interactive "$name" <&3 &
wait "$!"
