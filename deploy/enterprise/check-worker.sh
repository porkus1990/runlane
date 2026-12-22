#!/usr/bin/env bash
# Synthetic acceptance test. Neither container exposes a port or has external network access.
set -euo pipefail
export RUNLANE_NETWORK="runlane-check-$(openssl rand -hex 6)"
export RUNLANE_WORKER_IMAGE=${RUNLANE_WORKER_IMAGE:-$(docker image inspect --format '{{.Id}}' runlane:local-worker)}
export WERKBANK_SERVER=http://board:4317 WERKBANK_FAKE_EXECUTOR=1
export WERKBANK_OWNER_EMAIL=owner@example.org WERKBANK_OWNER_PASSWORD
WERKBANK_OWNER_PASSWORD=$(openssl rand -hex 24)
docker network create --internal "$RUNLANE_NETWORK" >/dev/null
server=
cleanup(){
  if [[ -n $server ]]; then docker rm -fv "$server" >/dev/null; fi
  docker network rm "$RUNLANE_NETWORK" >/dev/null
}
trap cleanup EXIT
server=$(docker run --network "$RUNLANE_NETWORK" --network-alias board --cap-drop ALL \
  --security-opt no-new-privileges -d -e WERKBANK_OWNER_EMAIL -e WERKBANK_OWNER_PASSWORD "${RUNLANE_SERVER_IMAGE:-runlane:local-enterprise-acceptance}")
for i in {1..30}; do
  if [[ $(docker inspect --format '{{.State.Health.Status}}' "$server") == healthy ]]; then break; fi
  sleep 1
done
check(){
 docker exec -i "$server" node --input-type=module - "$1" <<'JS'
import assert from 'node:assert/strict';
let cookie='';
async function api(path,body){
 const res=await fetch('http://127.0.0.1:4317/api/'+path,{method:body?'POST':'GET',headers:{cookie,...(body?{'content-type':'application/json'}:{})},body:JSON.stringify(body)});
 assert(res.ok,path+' '+res.status);
 if(!cookie)cookie=res.headers.get('set-cookie').split(';')[0];
 return res.json()
}
await api('auth/login',{email:process.env.WERKBANK_OWNER_EMAIL,password:process.env.WERKBANK_OWNER_PASSWORD});
if(process.argv[2]==='create'){
 assert.deepEqual((await api('runners')).runners,[]);
 const {columns,project}=await api('projects',{slug:'worker',name:'Worker'});
 const {card}=await api('projects/worker/cards',{column_id:columns[0].id,kind:'research',title:'Worker smoke',body:'Test',agent_config:{executor:'fake',approval_level:'none'}});
 await api('cards/'+card.id+'/runs',{});
 const {secret}=await api('api-tokens',{name:'worker',scopes:['runner'],project_id:project.id,expires_at:new Date(Date.now()+120000).toISOString()});
 console.log(secret);
}else{
 const {runs}=await api('runs');
 assert.equal(runs.length,1);
 assert.equal(runs[0].status,'succeeded',JSON.stringify(runs[0]));
 console.log('Isolated worker completed and exited.');
}
JS
}
check create | timeout 70 "$(dirname "$0")/worker.sh"
check verify
