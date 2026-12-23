#!/usr/bin/env bash
# Verifies the hardened compose start (HO-5): read-only root, dropped capabilities, resource limits, anonymous /ready.
# Run after `docker compose up --wait` (docker-compose.yml). Uses the running service, changes nothing.
set -euo pipefail
cd "$(dirname "$0")/../.."
port=${RUNLANE_HOST_PORT:-${WERKBANK_HOST_PORT:-4317}}
id=$(docker compose ps --quiet runlane)
[[ -n $id ]] || { echo 'Service runlane is not running.' >&2; exit 1; }
inspect(){ docker inspect --format "$1" "$id"; }
[[ $(inspect '{{.HostConfig.ReadonlyRootfs}}') == true ]] || { echo 'Root filesystem is not read-only.' >&2; exit 1; }
[[ $(inspect '{{.HostConfig.Memory}}') -gt 0 ]] || { echo 'No memory limit.' >&2; exit 1; }
[[ $(inspect '{{.HostConfig.PidsLimit}}') -gt 0 ]] || { echo 'No pids limit.' >&2; exit 1; }
[[ $(inspect '{{.HostConfig.NanoCpus}}') -gt 0 ]] || { echo 'No CPU limit.' >&2; exit 1; }
inspect '{{json .HostConfig.CapDrop}}' | grep -qi 'all' || { echo 'Capabilities are not dropped.' >&2; exit 1; }
inspect '{{json .HostConfig.SecurityOpt}}' | grep -q 'no-new-privileges' || { echo 'no-new-privileges missing.' >&2; exit 1; }
# The root is read-only: writing outside the data volume and tmpfs must fail.
if docker exec "$id" sh -c 'touch /usr/local/hardened-probe' 2>/dev/null; then
  echo 'Root filesystem is writable.' >&2; exit 1
fi
# Anonymous /ready shows the status only, no checks, version or revision.
body=$(curl -fsS "http://127.0.0.1:$port/ready")
[[ $body == '{"status":"ok"}' ]] || { echo "Unexpected anonymous /ready body: $body" >&2; exit 1; }
echo 'Hardened start check passed.'
