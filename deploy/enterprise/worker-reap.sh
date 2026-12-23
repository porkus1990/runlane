#!/usr/bin/env bash
# Removes worker containers (label runlane.worker=1) that are older than the wall-clock limit. Use it as a safety
# net when worker.sh was killed with SIGKILL (no trap runs then), e.g. from cron or a systemd timer every
# few minutes. Only containers with the label are touched. `--dry-run` only lists them.
#
# RUNLANE_WORKER_MAX_MINUTES          limit in minutes (default 65, same as worker.sh)
# RUNLANE_WORKER_REAP_GRACE_MINUTES   extra time before a container counts as stuck (default 5)
# RUNLANE_WORKER_REAP_MAX_AGE_SECONDS replaces limit and grace entirely (tests)
set -euo pipefail
dry=0
case "${1:-}" in
  --dry-run) dry=1;;
  '') ;;
  *) echo 'usage: worker-reap.sh [--dry-run]' >&2; exit 2;;
esac
for v in RUNLANE_WORKER_MAX_MINUTES RUNLANE_WORKER_REAP_GRACE_MINUTES RUNLANE_WORKER_REAP_MAX_AGE_SECONDS; do
  [[ -z ${!v:-} || ${!v} =~ ^[0-9]+$ ]] || { echo "worker-reap.sh: $v must be a non-negative integer" >&2; exit 2; }
done
max_age=${RUNLANE_WORKER_REAP_MAX_AGE_SECONDS:-$(( (10#${RUNLANE_WORKER_MAX_MINUTES:-65} + 10#${RUNLANE_WORKER_REAP_GRACE_MINUTES:-5}) * 60 ))}
now=$(date +%s)
removed=0
while IFS= read -r id; do
  [[ -n $id ]] || continue
  created=$(docker inspect --format '{{.Created}}' "$id" 2>/dev/null) || continue
  created_s=$(date -d "$created" +%s 2>/dev/null) || continue
  age=$(( now - created_s ))
  if (( age > 10#$max_age )); then
    name=$(docker inspect --format '{{.Name}}' "$id" 2>/dev/null || echo "$id")
    if (( dry )); then
      echo "would remove ${name#/} (age ${age}s)"
    else
      docker rm -f "$id" >/dev/null 2>&1 && echo "removed ${name#/} (age ${age}s)"
    fi
    removed=$((removed + 1))
  fi
done < <(docker ps -aq --filter label=runlane.worker=1 --no-trunc)
echo "worker-reap.sh: $removed container(s) over the limit of ${max_age}s"
