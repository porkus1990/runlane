#!/usr/bin/env bash
# Synthetic acceptance test. Neither container exposes a port or has external network access.
# Part 1: one-time token flow against a real server container. Part 2: operating profile of worker.sh
# (network rules, name/labels/limits, wall-clock limit, signal cleanup) and worker-reap.sh.
# Part 2 only creates resources named runlane-check-*/runlane-worker-check-* and removes them again.
set -euo pipefail
export RUNLANE_NETWORK="runlane-check-$(openssl rand -hex 6)"
export RUNLANE_WORKER_IMAGE=${RUNLANE_WORKER_IMAGE:-$(docker image inspect --format '{{.Id}}' runlane:local-worker)}
export RUNLANE_SERVER=http://board:4317 RUNLANE_FAKE_EXECUTOR=1
export RUNLANE_OWNER_EMAIL=owner@example.org RUNLANE_OWNER_PASSWORD
RUNLANE_OWNER_PASSWORD=$(openssl rand -hex 24)
docker network create --internal "$RUNLANE_NETWORK" >/dev/null
server=
workdir=$(mktemp -d)
open_network=
cleanup(){
  rm -rf "$workdir"
  { docker ps -aq --filter label=runlane.check=1; docker ps -aq --filter name=runlane-worker-check-; } | xargs -r docker rm -fv >/dev/null 2>&1 || true
  if [[ -n $open_network ]]; then docker network rm "$open_network" >/dev/null 2>&1 || true; fi
  if [[ -n $server ]]; then docker rm -fv "$server" >/dev/null; fi
  docker network rm "$RUNLANE_NETWORK" >/dev/null
}
trap cleanup EXIT
server=$(docker run --network "$RUNLANE_NETWORK" --network-alias board --cap-drop ALL \
  --security-opt no-new-privileges -d -e RUNLANE_OWNER_EMAIL -e RUNLANE_OWNER_PASSWORD "${RUNLANE_SERVER_IMAGE:-runlane:local-enterprise-acceptance}")
for i in {1..30}; do
  if [[ $(docker inspect --format '{{.State.Health.Status}}' "$server") == healthy ]]; then break; fi
  sleep 1
done
check(){
 docker exec -i "$server" node --input-type=module - "$@" <<'JS'
import assert from 'node:assert/strict';
let cookie='';
async function api(path,body){
 const res=await fetch('http://127.0.0.1:4317/api/'+path,{method:body?'POST':'GET',headers:{cookie,...(body?{'content-type':'application/json',origin:'http://127.0.0.1:4317'}:{})},body:JSON.stringify(body)});
 assert(res.ok,path+' '+res.status);
 if(!cookie)cookie=res.headers.get('set-cookie').split(';')[0];
 return res.json()
}
await api('auth/login',{email:process.env.RUNLANE_OWNER_EMAIL,password:process.env.RUNLANE_OWNER_PASSWORD});
const mode=process.argv[2];
if(mode==='create'){
 assert.deepEqual((await api('runners')).runners,[]);
 const {columns}=await api('projects',{slug:'worker',name:'Worker'});
 const runs=[];
 for(const title of ['Other run','Intended run']){
  const {card}=await api('projects/worker/cards',{column_id:columns[0].id,kind:'research',title,body:'Test',agent_config:{executor:'fake',approval_level:'none'}});
  runs.push((await api('cards/'+card.id+'/runs',{})).run.id);
 }
 // The one-time token is bound to the second run only.
 const {secret}=await api('runners/worker-tokens',{run_id:runs[1]});
 console.log(JSON.stringify({secret,other:runs[0],intended:runs[1]}));
}else{
 const {runs}=await api('runs');
 const status=Object.fromEntries(runs.map((r)=>[r.id,r.status]));
 const [other,intended]=[process.argv[3],process.argv[4]];
 if(mode==='verify'){
  assert.equal(status[intended],'succeeded',JSON.stringify(status));
  assert.equal(status[other],'queued','the worker took a run it was not issued for');
  console.log('Isolated worker took only its run and exited.');
 }else{
  assert.equal(status[other],'queued','a reused token started work');
  assert.equal(status[intended],'succeeded');
  console.log('The used-up token started nothing.');
 }
}
JS
}
umask 077
# worker.sh wants files of UID 1000; other accounts (CI) hand them over with sudo.
own(){ [[ $(id -u) == 1000 ]] || sudo chown 1000 "$1"; }
info=$(check create)
printf '%s' "$(sed -n 's/.*"secret":"\([^"]*\)".*/\1/p' <<<"$info")" > "$workdir/token"
other=$(sed -n 's/.*"other":"\([^"]*\)".*/\1/p' <<<"$info")
intended=$(sed -n 's/.*"intended":"\([^"]*\)".*/\1/p' <<<"$info")
worker="$(dirname "$0")/worker.sh"
# Without a token file, or with a world-readable one, the worker does not start.
if RUNLANE_WORKER_TOKEN_FILE="$workdir/missing" "$worker" 2>/dev/null; then echo 'worker started without a token' >&2; exit 1; fi
chmod 644 "$workdir/token"
if RUNLANE_WORKER_TOKEN_FILE="$workdir/token" "$worker" 2>/dev/null; then echo 'worker accepted a readable token file' >&2; exit 1; fi
chmod 600 "$workdir/token"; own "$workdir/token"
RUNLANE_WORKER_TOKEN_FILE="$workdir/token" timeout 70 "$worker"
check verify "$other" "$intended"
# The token is used up after the run finished: a second worker with it must fail.
if RUNLANE_WORKER_TOKEN_FILE="$workdir/token" timeout 30 "$worker" 2>/dev/null; then
  echo 'a used-up token started a worker' >&2; exit 1
fi
check reuse "$other" "$intended"

# ---- Part 2: operating profile ------------------------------------------------------------------------------
reap="$(dirname "$0")/worker-reap.sh"
bogus_server=http://unreachable:4317      # never answers: the worker keeps retrying until a limit stops it
printf '%s' rlw_check_not_a_real_token > "$workdir/token2"; chmod 600 "$workdir/token2"; own "$workdir/token2"
export RUNLANE_WORKER_TOKEN_FILE="$workdir/token2"
fails=()
expect_fail(){ # description, expected message pattern, command...
  local what=$1 pattern=$2 out rc=0; shift 2
  out=$("$@" 2>&1) || rc=$?
  if (( rc != 2 )) || ! grep -q -- "$pattern" <<<"$out"; then fails+=("$what (rc=$rc)"); fi
}
wait_container(){ # name -> waits until it exists
  for _ in {1..40}; do
    if [[ -n $(docker ps -q --filter "name=^$1\$") ]]; then return 0; fi
    sleep 0.5
  done
  return 1
}

# Network rules.
open_network="runlane-check-open-$(openssl rand -hex 4)"
docker network create --label runlane.check=1 "$open_network" >/dev/null
https=https://board.example.org
expect_fail 'https + open network + no proxy must abort' 'RUNLANE_WORKER_ALLOW_OPEN_EGRESS' \
  env RUNLANE_NETWORK="$open_network" RUNLANE_SERVER=$https "$worker"
expect_fail 'proxy with credentials must be refused' 'must not contain credentials' \
  env RUNLANE_NETWORK="$open_network" RUNLANE_SERVER=$https RUNLANE_WORKER_PROXY=http://user:pw@proxy:3128 "$worker"
expect_fail 'plain http on an open network must be refused' 'plain HTTP' \
  env RUNLANE_NETWORK="$open_network" RUNLANE_SERVER=http://board:4317 "$worker"
expect_fail 'memory below tmpfs + headroom must be refused' 'RUNLANE_WORKER_MEMORY_MB' \
  env RUNLANE_SERVER=$bogus_server RUNLANE_WORKER_TMPFS_MB=1024 RUNLANE_WORKER_MEMORY_MB=1200 "$worker"
expect_fail 'host network must be refused' 'Dedicated network' \
  env RUNLANE_NETWORK=host RUNLANE_SERVER=$https "$worker"
# Explicit opt-in and the proxy variant get past the network check (the 2-second limit then stops the worker).
for variant in allow proxy internal; do
  case $variant in
    allow) args=(RUNLANE_NETWORK="$open_network" RUNLANE_WORKER_ALLOW_OPEN_EGRESS=1);;
    proxy) args=(RUNLANE_NETWORK="$open_network" RUNLANE_WORKER_PROXY=http://proxy.example.org:3128);;
    internal) args=();;
  esac
  rc=0; out=$(env "${args[@]}" RUNLANE_SERVER=$https RUNLANE_WORKER_MAX_SECONDS=2 RUNLANE_WORKER_RUN_ID="check-net-$variant" "$worker" 2>&1) || rc=$?
  if (( rc != 124 )) || grep -q 'not --internal and no' <<<"$out"; then fails+=("network variant $variant should start (rc=$rc)"); fi
done

# Name, labels and limits of the container while it runs; wall-clock limit removes it.
RUNLANE_SERVER=$bogus_server RUNLANE_WORKER_MAX_SECONDS=25 RUNLANE_WORKER_RUN_ID=check-limits "$worker" >"$workdir/limits.log" 2>&1 &
limits_pid=$!
if wait_container runlane-worker-check-limits; then
  fmt='{{index .Config.Labels "runlane.worker"}}|{{index .Config.Labels "runlane.run"}}|{{.HostConfig.Privileged}}|{{.HostConfig.CapDrop}}|{{.HostConfig.ReadonlyRootfs}}|{{.HostConfig.SecurityOpt}}|{{.HostConfig.LogConfig.Type}} {{.HostConfig.LogConfig.Config}}|{{.HostConfig.Memory}}|{{.HostConfig.Ulimits}}|{{.HostConfig.Binds}}|{{.Config.StopTimeout}}'
  info=$(docker inspect --format "$fmt" runlane-worker-check-limits)
  expected='1|check-limits|false|[ALL]|true|[no-new-privileges]|json-file map[max-file:3 max-size:10m]|2415919104|[nofile=4096:4096]|[]|30'
  if [[ $info != "$expected"* ]]; then fails+=("container settings differ: $info"); fi
  if docker inspect --format '{{json .Config.Env}}' runlane-worker-check-limits | grep -qE 'rlw_|wbw_'; then fails+=('token visible in docker inspect'); fi
  # The reaper leaves a young container alone and (with a tiny age limit) removes it, but only labelled ones.
  docker run -d --label runlane.check=1 --name runlane-check-unlabeled --network none --entrypoint sleep "$RUNLANE_WORKER_IMAGE" 120 >/dev/null
  "$reap" >/dev/null
  if [[ -z $(docker ps -q --filter name=runlane-worker-check-limits) ]]; then fails+=('reaper removed a young worker'); fi
  sleep 2
  RUNLANE_WORKER_REAP_MAX_AGE_SECONDS=1 "$reap" --dry-run | grep -q 'runlane-worker-check-limits' || fails+=('reaper dry run did not list the old worker')
  if [[ -z $(docker ps -q --filter name=runlane-worker-check-limits) ]]; then fails+=('dry run removed a container'); fi
  RUNLANE_WORKER_REAP_MAX_AGE_SECONDS=1 "$reap" >/dev/null
  if [[ -n $(docker ps -aq --filter name=runlane-worker-check-limits) ]]; then fails+=('reaper did not remove the old worker'); fi
  if [[ -z $(docker ps -q --filter name=runlane-check-unlabeled) ]]; then fails+=('reaper removed an unlabelled container'); fi
  docker rm -fv runlane-check-unlabeled >/dev/null
else
  fails+=('limits worker did not start')
fi
wait "$limits_pid" 2>/dev/null || true

rc=0; RUNLANE_SERVER=$bogus_server RUNLANE_WORKER_MAX_SECONDS=6 RUNLANE_WORKER_RUN_ID=check-timeout "$worker" >"$workdir/timeout.log" 2>&1 || rc=$?
if (( rc != 124 )); then fails+=("wall-clock limit did not end the worker with 124 (rc=$rc)"); fi
if [[ -n $(docker ps -aq --filter name=runlane-worker-check-timeout) ]]; then fails+=('timed-out container was left behind'); fi

# SIGTERM to worker.sh removes the container.
RUNLANE_SERVER=$bogus_server RUNLANE_WORKER_RUN_ID=check-signal "$worker" >"$workdir/signal.log" 2>&1 &
signal_pid=$!
if wait_container runlane-worker-check-signal; then
  kill -TERM "$signal_pid"
  wait "$signal_pid" 2>/dev/null || true
  for _ in {1..40}; do
    if [[ -z $(docker ps -aq --filter name=runlane-worker-check-signal) ]]; then break; fi
    sleep 0.5
  done
  if [[ -n $(docker ps -aq --filter name=runlane-worker-check-signal) ]]; then fails+=('SIGTERM left the container behind'); fi
else
  fails+=('signal worker did not start')
fi

# Agent credentials: a world-readable file is refused, a 0600 file is mounted read-only and not in the environment.
printf '%s' '{"synthetic":"credentials"}' > "$workdir/agent.json"; chmod 644 "$workdir/agent.json"
expect_fail 'readable agent credentials must be refused' 'agent credentials' \
  env RUNLANE_SERVER=$bogus_server RUNLANE_WORKER_AGENT_AUTH_FILE="$workdir/agent.json" "$worker"
chmod 600 "$workdir/agent.json"; own "$workdir/agent.json"
RUNLANE_SERVER=$bogus_server RUNLANE_WORKER_MAX_SECONDS=15 RUNLANE_WORKER_RUN_ID=check-agent RUNLANE_WORKER_AGENT_AUTH_FILE="$workdir/agent.json" "$worker" >"$workdir/agent.log" 2>&1 &
agent_pid=$!
if wait_container runlane-worker-check-agent; then
  mounts=$(docker inspect --format '{{range .Mounts}}{{.Destination}}:{{.RW}} {{end}}' runlane-worker-check-agent)
  grep -q '/run/secrets/runlane_agent_auth:false' <<<"$mounts" || fails+=("agent credentials not mounted read-only: $mounts")
  if docker inspect --format '{{json .Config.Env}}' runlane-worker-check-agent | grep -q 'synthetic'; then fails+=('agent credentials visible in docker inspect'); fi
  docker rm -f runlane-worker-check-agent >/dev/null 2>&1 || true
else
  fails+=('agent worker did not start')
fi
wait "$agent_pid" 2>/dev/null || true

if (( ${#fails[@]} )); then
  printf 'worker profile check failed: %s\n' "${fails[@]}" >&2
  exit 1
fi
echo 'Worker profile: network rules, labels/limits, wall-clock limit, signal cleanup and reaper are in order.'
