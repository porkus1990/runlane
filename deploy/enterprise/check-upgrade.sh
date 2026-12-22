#!/usr/bin/env bash
# Run only against an ephemeral volume. Simulate an abrupt restart between the two releases.
set -euo pipefail
: "${RUNLANE_PRIOR_IMAGE:?Supply the previously tested alpha image}"
export WERKBANK_OWNER_EMAIL=owner@example.org WERKBANK_OWNER_PASSWORD
WERKBANK_OWNER_PASSWORD=$(openssl rand -hex 24)
volume=$(docker volume create)
snapshot=
container=
cleanup(){
 if [[ -n $container ]]; then docker rm -fv "$container" >/dev/null; fi
 if [[ -n $snapshot ]]; then docker volume rm "$snapshot" >/dev/null; fi
 docker volume rm "$volume" >/dev/null
}
trap cleanup EXIT
snapshot=$(docker volume create)
for phase in seed upgrade restart rollback; do
 started=$SECONDS
 data=$volume
 if [[ $phase == rollback ]]; then data=$snapshot; fi
 image=${RUNLANE_SERVER_IMAGE:-runlane:local-enterprise-acceptance}
 if [[ $phase == seed || $phase == rollback ]]; then image=$RUNLANE_PRIOR_IMAGE; fi
 container=$(docker run --network none --cap-drop ALL --security-opt no-new-privileges -d -e WERKBANK_EMBEDDED_RUNNER=0 -e WERKBANK_OWNER_EMAIL -e WERKBANK_OWNER_PASSWORD -v "$data:/data" "$image")
 for i in {1..30}; do
   if [[ $(docker inspect --format '{{.State.Health.Status}}' "$container") == healthy ]]; then break; fi
   sleep 1
 done
 [[ $(docker inspect --format '{{.State.Health.Status}}' "$container") == healthy ]]
 echo "$phase healthy in $((SECONDS-started))s"
 docker exec -i "$container" node --input-type=module - "$phase" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
const phase=process.argv[2];
let cookie='';
async function api(path,body){
 const res=await fetch('http://127.0.0.1:4317/api/'+path,{method:body?'POST':'GET',headers:{cookie,...(body?{'content-type':'application/json'}:{})},body:JSON.stringify(body)});
 assert(res.ok,path+' '+res.status);
 if(!cookie)cookie=res.headers.get('set-cookie').split(';')[0];
 return res.json()
}
await api('auth/login',{email:process.env.WERKBANK_OWNER_EMAIL,password:process.env.WERKBANK_OWNER_PASSWORD});
// Record only public metadata in the disposable test volume. Alpha 1 predates
// project-scoped tokens and the team API. On rollback its own contract applies.
const baseline = '/data/upgrade-test-baseline.json';
async function state() {
 const {tokens} = await api('api-tokens');
 assert.equal(tokens.length,1);
 const [token] = tokens;
 assert(token.id);
 assert.equal(token.name,'old');
 assert.deepEqual(token.scopes,['api:read']);
 const {cards} = await api('projects/migration/board');
 assert(cards.every(card=>card.id));
 assert.equal(new Set(cards.map(card=>card.id)).size,cards.length);
 return {
   token: {id:token.id, name:token.name, scopes:token.scopes, project_id:token.project_id},
   cards: cards.map(card=>card.id).sort(),
 };
}
if(phase==='seed'){
 const {columns}=await api('projects',{slug:'migration',name:'Migration'});
 for(let i=0;i<100;i++)await api('projects/migration/cards',{column_id:columns[0].id,title:'Example '+i});
 await api('api-tokens',{name:'old',scopes:['api:read']});
 const original=await state();
 assert.equal(original.cards.length,100);
 writeFileSync(baseline,JSON.stringify(original));
}else{
 const original=JSON.parse(readFileSync(baseline,'utf8'));
 const current=await state();
 assert.equal(current.token.id,original.token.id);
 if(phase==='rollback'){
   assert.deepEqual(current.cards,original.cards);
   assert.equal(current.token.project_id,original.token.project_id);
 }else{
   assert.equal(current.token.project_id,null);
   assert.equal((await api('team')).members.length,0);
   assert(original.cards.every(id=>current.cards.includes(id)));
 }
 const samples=[];
 const start=performance.now();
 await Promise.all(Array.from({length:10},async()=>{
  for(let i=0;i<20;i++){
   const t=performance.now();
   const board=await api('projects/migration/board');
   assert.equal(board.cards.length,phase==='restart'?101:100);
   samples.push(performance.now()-t);
  }
 }));
 if(phase==='upgrade'){
   const board=await api('projects/migration/board');
   await api('projects/migration/cards',{column_id:board.cards[0].column_id,title:'Post-upgrade sample'});
 }
 console.log({phase,requests:samples.length,ms:Math.round(performance.now()-start),p95:Math.round(samples.sort((a,b)=>a-b)[189])});
}
JS
 if [[ $phase == upgrade ]]; then docker kill "$container" >/dev/null; else docker stop "$container" >/dev/null; fi
 if [[ $phase == seed ]]; then
   # Only the disposable test volume contains a generated local test key.
   # The live rollback uses the separately secured key and snapshot.
   docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges \
     -v "$volume:/source:ro" -v "$snapshot:/data" "$image" cp -R /source/. /data/
 fi
 docker rm -fv "$container" >/dev/null
 container=
done
