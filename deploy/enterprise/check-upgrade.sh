#!/usr/bin/env bash
# Run only against an ephemeral volume. Simulate an abrupt restart between the two releases.
set -euo pipefail
: "${RUNLANE_PRIOR_IMAGE:?Supply the previously tested alpha image}"
export WERKBANK_OWNER_EMAIL=owner@example.org WERKBANK_OWNER_PASSWORD
WERKBANK_OWNER_PASSWORD=$(openssl rand -hex 24)
volume=$(docker volume create)
container=
cleanup(){
 if [[ -n $container ]]; then docker rm -fv "$container" >/dev/null; fi
 docker volume rm "$volume" >/dev/null
}
trap cleanup EXIT
for phase in seed upgrade restart; do
 image=${RUNLANE_SERVER_IMAGE:-runlane:local-enterprise-acceptance}
 if [[ $phase == seed ]]; then image=$RUNLANE_PRIOR_IMAGE; fi
 container=$(docker run --network none --cap-drop ALL --security-opt no-new-privileges -d -e WERKBANK_EMBEDDED_RUNNER=0 -e WERKBANK_OWNER_EMAIL -e WERKBANK_OWNER_PASSWORD -v "$volume:/data" "$image")
 for i in {1..30}; do
   if [[ $(docker inspect --format '{{.State.Health.Status}}' "$container") == healthy ]]; then break; fi
   sleep 1
 done
 docker exec -i "$container" node --input-type=module - "$phase" <<'JS'
import assert from 'node:assert/strict';
const phase=process.argv[2];
let cookie='';
async function api(path,body){
 const res=await fetch('http://127.0.0.1:4317/api/'+path,{method:body?'POST':'GET',headers:{cookie,...(body?{'content-type':'application/json'}:{})},body:JSON.stringify(body)});
 assert(res.ok,path+' '+res.status);
 if(!cookie)cookie=res.headers.get('set-cookie').split(';')[0];
 return res.json()
}
await api('auth/login',{email:process.env.WERKBANK_OWNER_EMAIL,password:process.env.WERKBANK_OWNER_PASSWORD});
if(phase==='seed'){
 const {columns}=await api('projects',{slug:'migration',name:'Migration'});
 for(let i=0;i<100;i++)await api('projects/migration/cards',{column_id:columns[0].id,title:'Example '+i});
 await api('api-tokens',{name:'old',scopes:['api:read']});
}else{
 assert.equal((await api('api-tokens')).tokens[0].project_id,null);
 assert.equal((await api('team')).members.length,0);
 const samples=[];
 const start=performance.now();
 await Promise.all(Array.from({length:10},async()=>{
  for(let i=0;i<20;i++){
   const t=performance.now();
   const board=await api('projects/migration/board');
   assert.equal(board.cards.length,100);
   samples.push(performance.now()-t);
  }
 }));
 console.log({phase,requests:samples.length,ms:Math.round(performance.now()-start),p95:Math.round(samples.sort((a,b)=>a-b)[189])});
}
JS
 if [[ $phase == upgrade ]]; then docker kill "$container" >/dev/null; fi
 docker rm -fv "$container" >/dev/null
 container=
done
