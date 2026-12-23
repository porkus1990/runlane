#!/usr/bin/env bash
# Starts one isolated, single-use worker (see docs/enterprise.md, "Einmal-Runner").
#
# Secrets (never passed as an argument or with `docker run -e`, so they stay out of the process list and
# `docker inspect`): the one-time worker token (RUNLANE_WORKER_TOKEN_FILE, POST /api/runners/worker-tokens)
# and, optionally, agent credentials (RUNLANE_WORKER_AGENT_AUTH_FILE). Both are files with mode 0600 or 0400
# that are bind-mounted read-only.
#
# Egress: the network must be provisioned first. For an HTTPS server the network has to be `--internal` with
# an allowlist proxy (RUNLANE_WORKER_PROXY, see docker-compose.worker-egress.yml), or the operator enforces
# egress rules elsewhere and sets RUNLANE_WORKER_ALLOW_OPEN_EGRESS=1.
#
# Lifetime: a wall-clock limit around `docker run`, a named container (runlane-worker-<run id or random>) with
# labels, cleanup on SIGTERM/SIGINT/exit. If this script is killed with SIGKILL, run worker-reap.sh.
set -euo pipefail

die(){ echo "worker.sh: $*" >&2; exit 2; }
warn(){ echo "worker.sh: warning: $*" >&2; }
is_uint(){ [[ ${1:-} =~ ^[0-9]+$ ]] && (( 10#$1 > 0 )); }

: "${RUNLANE_NETWORK:?Supply a dedicated Docker network}"
: "${RUNLANE_SERVER:=${WERKBANK_SERVER:-}}"
: "${RUNLANE_SERVER:?Supply the server URL}"
: "${RUNLANE_WORKER_IMAGE:?Supply an approved worker image}"
if [[ ! $RUNLANE_WORKER_IMAGE =~ ^(sha256:|[a-zA-Z0-9._:/-]+@sha256:)[a-f0-9]{64}$ ]]; then
  die 'use a locally approved worker image pinned by SHA-256 digest'
fi
: "${RUNLANE_WORKER_TOKEN_FILE:?Supply the file with the one-time worker token}"
case "$RUNLANE_NETWORK" in host|bridge|default|container:*|none) die 'Dedicated network required';; esac

network_internal=$(docker network inspect --format '{{.Internal}}' "$RUNLANE_NETWORK" 2>/dev/null) \
  || die "network $RUNLANE_NETWORK does not exist"
[[ $(docker network inspect --format '{{.Driver}}' "$RUNLANE_NETWORK") == bridge ]] || die 'a dedicated bridge network is required'
proxy=${RUNLANE_WORKER_PROXY:-}
if [[ -n $proxy ]]; then
  [[ $proxy == http://* || $proxy == https://* ]] || die 'RUNLANE_WORKER_PROXY must be an http:// or https:// URL'
  [[ $proxy != *@* ]] || die 'RUNLANE_WORKER_PROXY must not contain credentials; restrict the proxy by network instead'
fi
if [[ $RUNLANE_SERVER != https://* ]]; then
  [[ $RUNLANE_SERVER == http://* && $network_internal == true ]] || die 'plain HTTP is only allowed inside an --internal network'
elif [[ $network_internal != true ]]; then
  # A non-internal network gives the worker (and the agent it runs) unrestricted internet access.
  if [[ -z $proxy && ${RUNLANE_WORKER_ALLOW_OPEN_EGRESS:-0} != 1 ]]; then
    die "network $RUNLANE_NETWORK is not --internal and no RUNLANE_WORKER_PROXY is set: the worker would have open internet access. Use the allowlist proxy (deploy/enterprise/docker-compose.worker-egress.yml), or set RUNLANE_WORKER_ALLOW_OPEN_EGRESS=1 if egress is restricted elsewhere (firewall)."
  fi
  if [[ -z $proxy ]]; then
    warn "RUNLANE_WORKER_ALLOW_OPEN_EGRESS=1: the worker has unrestricted outbound access"
  else
    warn "network $RUNLANE_NETWORK is not --internal: the proxy only restricts what honours it; use an --internal network"
  fi
fi

# Secret files: regular file, no link, not empty, mode 0600/0400. Prints the resolved path.
secret_file(){
  local file=$1 what=$2 mode
  if [[ ! -f $file || -L $file || ! -s $file ]]; then
    die "No $what: the file is missing, empty or not a regular file"
  fi
  mode=$(stat -c '%a' "$file")
  [[ $mode == 600 || $mode == 400 ]] || die "The $what file must have mode 0600 or 0400"
  # The worker runs as UID 1000 without capabilities; with these modes only the owner can read the file.
  [[ $(stat -c '%u' "$file") == 1000 ]] || die "The $what file must belong to UID 1000 (chown 1000 $file)"
  readlink -f "$file"
}
token_file=$(secret_file "$RUNLANE_WORKER_TOKEN_FILE" 'worker token')
agent_args=()
if [[ -n ${RUNLANE_WORKER_AGENT_AUTH_FILE:-} ]]; then
  agent_file=$(secret_file "$RUNLANE_WORKER_AGENT_AUTH_FILE" 'agent credentials')
  # Only the path is passed as an environment variable, never the content. The example image copies the file
  # into the worker's home (see Dockerfile.worker-agent.example).
  agent_args=(--mount "type=bind,src=$agent_file,dst=/run/secrets/runlane_agent_auth,readonly"
    --env RUNLANE_AGENT_AUTH_FILE=/run/secrets/runlane_agent_auth)
fi

# Limits. The tmpfs mounts count against the container memory limit, so the default memory is the sum of
# /work, /tmp and 1024 MiB of headroom for the processes.
tmpfs_mb=${RUNLANE_WORKER_TMPFS_MB:-${RUNLANE_WORKER_DISK_MIB:-1024}}
is_uint "$tmpfs_mb" || die 'RUNLANE_WORKER_TMPFS_MB must be a positive integer'
tmp_mb=256
memory_mb=${RUNLANE_WORKER_MEMORY_MB:-${RUNLANE_WORKER_MEMORY_MIB:-$((10#$tmpfs_mb + tmp_mb + 1024))}}
is_uint "$memory_mb" || die 'RUNLANE_WORKER_MEMORY_MB must be a positive integer'
if (( 10#$memory_mb < 10#$tmpfs_mb + tmp_mb + 256 )); then
  die "RUNLANE_WORKER_MEMORY_MB ($memory_mb) leaves less than 256 MiB for processes once /work (${tmpfs_mb} MiB) and /tmp (${tmp_mb} MiB) are full; raise it or lower RUNLANE_WORKER_TMPFS_MB"
fi
max_minutes=${RUNLANE_WORKER_MAX_MINUTES:-65}   # default max_runtime_min (60) + 5
is_uint "$max_minutes" || die 'RUNLANE_WORKER_MAX_MINUTES must be a positive integer'
max_seconds=${RUNLANE_WORKER_MAX_SECONDS:-${RUNLANE_WORKER_RUNTIME_SECONDS:-$((10#$max_minutes * 60))}}   # seconds override
is_uint "$max_seconds" || die 'RUNLANE_WORKER_MAX_SECONDS must be a positive integer'
pids=${RUNLANE_WORKER_PIDS:-256}
is_uint "$pids" || die 'RUNLANE_WORKER_PIDS must be a positive integer'
nofile=${RUNLANE_WORKER_NOFILE:-4096}
is_uint "$nofile" || die 'RUNLANE_WORKER_NOFILE must be a positive integer'
stop_timeout=${RUNLANE_WORKER_STOP_TIMEOUT:-30}
is_uint "$stop_timeout" || die 'RUNLANE_WORKER_STOP_TIMEOUT must be a positive integer'

run_id=${RUNLANE_WORKER_RUN_ID:-}
if [[ -n $run_id ]]; then
  [[ $run_id =~ ^[A-Za-z0-9_.-]{1,64}$ ]] || die 'RUNLANE_WORKER_RUN_ID may only contain letters, digits, _ . - (max 64)'
  suffix=$run_id
else
  suffix=$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')
fi
name="runlane-worker-$suffix"

proxy_args=()
if [[ -n $proxy ]]; then
  # Exported so that `--env NAME` takes the value from this process instead of a command-line argument.
  # (The proxy URL has no credentials, see above.)
  server_host=${RUNLANE_SERVER#*://}; server_host=${server_host%%[/:]*}
  export HTTPS_PROXY=$proxy HTTP_PROXY=$proxy https_proxy=$proxy http_proxy=$proxy
  export NO_PROXY="localhost,127.0.0.1,$server_host" no_proxy="localhost,127.0.0.1,$server_host"
  proxy_args=(--env HTTPS_PROXY --env HTTP_PROXY --env https_proxy --env http_proxy --env NO_PROXY --env no_proxy)
fi

cleanup(){
  # The container normally removes itself (--rm); this catches a timeout or a signal that left it behind.
  docker rm -f "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP

label_run=${run_id:-none}
# --kill-after: if the docker client ignores TERM, KILL it; the container is removed by cleanup either way.
timeout --kill-after=20 "$max_seconds" docker run --rm --pull never --init --ipc private --name "$name" \
  --label runlane.worker=1 --label "runlane.run=$label_run" \
  --network "$RUNLANE_NETWORK" --read-only --cap-drop ALL \
  --user 1000:1000 --security-opt no-new-privileges --pids-limit "$pids" \
  --memory "${memory_mb}m" --memory-swap "${memory_mb}m" --cpus "${RUNLANE_WORKER_CPUS:-2}" \
  --ulimit "nofile=$nofile:$nofile" --stop-timeout "$stop_timeout" \
  --log-driver json-file --log-opt max-size=10m --log-opt max-file=3 \
  --tmpfs "/work:rw,nosuid,nodev,size=${tmpfs_mb}m,uid=1000,gid=1000,mode=700" \
  --tmpfs "/tmp:rw,nosuid,nodev,size=${tmp_mb}m,mode=1777" \
  --mount "type=bind,src=$token_file,dst=/run/secrets/runlane_runner_token,readonly" \
  --env RUNLANE_RUNNER_TOKEN_FILE=/run/secrets/runlane_runner_token \
  --env RUNLANE_SERVER --env RUNLANE_FAKE_EXECUTOR="${RUNLANE_FAKE_EXECUTOR:-${WERKBANK_FAKE_EXECUTOR:-0}}" \
  ${proxy_args[@]+"${proxy_args[@]}"} ${agent_args[@]+"${agent_args[@]}"} \
  "$RUNLANE_WORKER_IMAGE" &
child=$!
rc=0
wait "$child" || rc=$?
if (( rc == 124 )); then
  echo "worker.sh: wall-clock limit of ${max_seconds}s reached, container $name removed" >&2
fi
exit "$rc"
