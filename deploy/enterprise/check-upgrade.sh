#!/usr/bin/env bash
# Run only against an ephemeral volume. Simulate an abrupt restart between the two releases.
set -euo pipefail
# The previous release is either a ready image (RUNLANE_PRIOR_IMAGE) or built from a git ref (UPGRADE_FROM_REF).
# Without UPGRADE_FROM_REF the newest local v* tag is used, falling back to the Alpha 1 commit.
if [[ -z ${RUNLANE_PRIOR_IMAGE:-} ]]; then
 repo=$(cd "$(dirname "$0")/../.." && pwd)
 ref=${UPGRADE_FROM_REF:-$(git -C "$repo" tag --list 'v*' --sort=-v:refname | head -n 1)}
 ref=${ref:-093719ec86f719cea67a30dad2e13a2dd44c8d30}
 git -C "$repo" rev-parse --verify --quiet "$ref^{commit}" >/dev/null || { echo "Unknown UPGRADE_FROM_REF: $ref" >&2; exit 2; }
 echo "Upgrading from $ref"
 RUNLANE_PRIOR_IMAGE=runlane:prior-release
 git -C "$repo" archive "$ref" | docker build --tag "$RUNLANE_PRIOR_IMAGE" -
fi
export RUNLANE_OWNER_EMAIL=owner@example.org RUNLANE_OWNER_PASSWORD
RUNLANE_OWNER_PASSWORD=$(openssl rand -hex 24)
# A release from before the rename only reads the old names.
export WERKBANK_OWNER_EMAIL=$RUNLANE_OWNER_EMAIL WERKBANK_OWNER_PASSWORD=$RUNLANE_OWNER_PASSWORD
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
 container=$(docker run --network none --cap-drop ALL --security-opt no-new-privileges -d -e RUNLANE_EMBEDDED_RUNNER=0 -e RUNLANE_OWNER_EMAIL -e RUNLANE_OWNER_PASSWORD -e WERKBANK_EMBEDDED_RUNNER=0 -e WERKBANK_OWNER_EMAIL -e WERKBANK_OWNER_PASSWORD -v "$data:/data" "$image")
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
const initialPassword='initial-password-for-upgrade-check';
const memberPassword='member-password-for-upgrade-check';
async function api(path,body){
 const res=await fetch('http://127.0.0.1:4317/api/'+path,{method:body?'POST':'GET',headers:{cookie,origin:'http://localhost:4317',...(body?{'content-type':'application/json'}:{})},body:JSON.stringify(body)});
 assert(res.ok,path+' '+res.status);
 if(!cookie)cookie=res.headers.get('set-cookie').split(';')[0];
 return res.json()
}
await api('auth/login',{email:process.env.RUNLANE_OWNER_EMAIL,password:process.env.RUNLANE_OWNER_PASSWORD});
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
 // A former member without any project membership (HD-4). Releases without the endpoint skip this.
 const made=await fetch('http://127.0.0.1:4317/api/team',{method:'POST',headers:{cookie,origin:'http://localhost:4317','content-type':'application/json'},body:JSON.stringify({name:'Member',email:'member@example.org',password:initialPassword})});
 if(made.ok){
  writeFileSync('/data/seeded-member','1');
  // Since Alpha 4 a new member has to replace the password set by the owner before anything else.
  const signIn=password=>fetch('http://127.0.0.1:4317/api/auth/login',{method:'POST',headers:{origin:'http://localhost:4317','content-type':'application/json'},body:JSON.stringify({email:'member@example.org',password})});
  const first=await signIn(initialPassword);
  assert(first.ok,'first member login '+first.status);
  const changed=await fetch('http://127.0.0.1:4317/api/auth/password',{method:'POST',headers:{cookie:first.headers.get('set-cookie').split(';')[0],origin:'http://localhost:4317','content-type':'application/json'},body:JSON.stringify({current_password:initialPassword,new_password:memberPassword})});
  assert(changed.ok,'member password change '+changed.status);
 }
}else{
 const original=JSON.parse(readFileSync(baseline,'utf8'));
 const current=await state();
 assert.equal(current.token.id,original.token.id);
 if(phase==='rollback'){
  // The previous release answers with its own contract: no readiness or team checks.
  assert.deepEqual(current.cards,original.cards);
  assert.equal(current.token.project_id,original.token.project_id);
 }else{
  const ready=await fetch('http://127.0.0.1:4317/ready');
  assert.equal(ready.status,200,'/ready after '+phase);
  assert.equal((await ready.json()).status,'ok');
  assert.equal(current.token.project_id,null);
  assert(original.cards.every(id=>current.cards.includes(id)));
 const {existsSync}=await import('node:fs');
 const seeded=existsSync('/data/seeded-member');
 assert.equal((await api('team')).members.length,seeded?1:0);
 if(seeded){
  // The member survives the upgrade but belongs to no project: diagnostics must say so (HD-4).
  if(phase==='upgrade'){
   const before=await api('diagnostics');
   assert(before.notices.includes('members_without_access'),'members_without_access after upgrade');
   assert.equal(before.membersWithoutAccess,1);
   const project=(await api('projects')).projects.find(p=>p.slug==='migration');
   const done=await api('team/migrate-access',{project_id:project.id,role:'viewer'});
   assert.equal(done.assigned,1);
  }
  const after=await api('diagnostics');
  assert.equal(after.membersWithoutAccess,0);
  assert(!after.notices.includes('members_without_access'));
  const login=await fetch('http://127.0.0.1:4317/api/auth/login',{method:'POST',headers:{origin:'http://localhost:4317','content-type':'application/json'},body:JSON.stringify({email:'member@example.org',password:memberPassword})});
  assert(login.ok,'member login '+login.status);
  const memberCookie=login.headers.get('set-cookie').split(';')[0];
  const seen=await (await fetch('http://127.0.0.1:4317/api/projects',{headers:{cookie:memberCookie}})).json();
  assert.deepEqual(seen.projects.map(p=>p.slug),['migration']);
 }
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
