const assert=require('node:assert/strict');
const {validatePlan,createFixtureCoordinator,actualDispatch,required}=require('./qaSharedMutexCoordinator.fixture.cjs');
const plan=require('./qaSharedMutexPlan.json');
function lock(){let owner=null,abandoned=false;return {tryAcquire(x){if(owner)return 'BUSY';owner=x;if(abandoned){abandoned=false;return 'ABANDONED'}return 'ACQUIRED'},release(x){assert.equal(owner,x);owner=null},isOwner(x){return owner===x},abandon(){abandoned=true}}}
let pass=0;const ok=()=>pass++;
(async()=>{
 assert.equal(validatePlan().paths,6);ok();assert.throws(actualDispatch,/NOT_DEPLOYED/);ok();
 for(const change of [p=>p.actualDispatch=true,p=>p.completeCallerInventory=true,p=>p.mutex='other',p=>p.candidatePaths.pop(),p=>p.candidatePaths[4].strategy='CLAIM_BEFORE_LOCK',p=>p.candidatePaths[5].strategy='CHILD_OWNS']){let p=structuredClone(plan);change(p);assert.throws(()=>validatePlan(p));ok()}
 const l=lock(),trace=[],c=createFixtureCoordinator({mode:'FIXTURE_ONLY',lock:l,trace});
 for(const p of ['gateway-attendance','heartbeat','prod-sync-chain','snapshot-readonly','qa']){let n=0;await c.run(p,{body:async()=>{n++}});assert.equal(n,1);ok()}
 let claims=0,group=0,user=0;
 await c.run('user-command-executor',{claim:async()=>{claims++;assert.equal(trace.at(-1)[1],'CLAIM_AFTER_LOCK');return {kind:'GROUP'}},groupBody:async()=>{group++}});assert.equal(claims,1);assert.equal(group,1);ok();
 await c.run('user-command-executor',{claim:async()=>{claims++;return {kind:'USER'}},body:async()=>{user++}});assert.equal(user,1);ok();
 await assert.rejects(()=>c.run('group-executor',{body:async()=>{throw Error('must not run')}}),/NESTED_GROUP/);ok();
 let unblock;const wait=new Promise(r=>unblock=r);const pending=c.run('gateway-attendance',{body:()=>wait});
 for(const p of ['heartbeat','prod-sync-chain','snapshot-readonly','qa','user-command-executor']){let calls=0;const r=await c.run(p,{body:async()=>{calls++},claim:async()=>{calls++}});assert.equal(r.result,'BUSY_NO_IO');assert.equal(calls,0);ok()}
 unblock();await pending;ok();
 for(const p of ['heartbeat','qa']){const r=await c.run(p,{body:async()=>{}});assert.equal(r.result,'FIXTURE_COORDINATED');ok()}
 const l2=lock(),c2=createFixtureCoordinator({mode:'FIXTURE_ONLY',lock:l2,trace:[]});l2.abandon();let touched=false;const r=await c2.run('qa',{body:async()=>{touched=true}});assert.equal(r.result,'HOLD');assert.equal(touched,false);assert.equal(c2.status().halt,true);ok();
 const c3=createFixtureCoordinator({mode:'FIXTURE_ONLY',lock:lock(),trace:[]});await assert.rejects(c3.run('gateway-attendance',{body:async()=>{throw Error('ambiguous')}}),/ambiguous/);assert.equal(c3.status().halt,true);await assert.rejects(c3.run('qa',{body:async()=>{}}),/AMBIGUOUS_HOLD/);ok();
 await assert.rejects(c.run('unknown',{body:async()=>{}}),/UNREGISTERED_CALLER/);ok();
 assert.throws(()=>createFixtureCoordinator({mode:'ACTUAL',lock:l,trace:[]}),/FIXTURE_ONLY/);ok();
 // Every actual simulated I/O occurred while lock was held, and lock release follows IO_END.
 let owner=null;for(const [route,event] of trace){if(event==='LOCK_ACQUIRED'){assert.equal(owner,null);owner=route}if(event==='IO_BEGIN'||event==='IO_END'||event==='CLAIM_AFTER_LOCK')assert.equal(owner,route);if(event==='LOCK_RELEASED'){assert.equal(owner,route);owner=null}}assert.equal(owner,null);ok();
 console.log('SHARED_MUTEX_COORDINATION_FIXTURE '+pass+'/'+pass+' PASS; actualDispatch=false; operationalChanges=0');
})().catch(e=>{console.error(e);process.exitCode=1});
