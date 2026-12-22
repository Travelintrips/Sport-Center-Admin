// Implementation model for same-lock discipline. No real SDK/DB/worker,
// production mutex or real execution mode. All callbacks are synthetic.
const plan=require('./qaSharedMutexPlan.json');
const {sha}=require('./qaPhysicalLifecycleEvidence.fixture-contract.cjs');
const {randomUUID}=require('node:crypto');
const guard=(x,c)=>{if(!x)throw Error(c)};
const required=['gateway-attendance','heartbeat','prod-sync-chain','snapshot-readonly','user-command-executor','group-executor'];
function validatePlan(p=plan){
 guard(p.scope==='SOURCE_ONLY_UNAPPLIED'&&p.reviewHead==='32e7b3e8c18e1ecdd4a070225ed4783572140a50'&&p.reviewId===6459106204&&p.serial==='TDBD234200545'&&p.mutex==='Global\\X904_VMSC_PRIMARY_SYNC'&&p.actualDeployment===false&&p.actualDispatch===false&&p.completeCallerInventory===false,'PLAN_SCOPE');
 guard(p.candidatePaths.length===required.length&&required.every(id=>p.candidatePaths.filter(x=>x.id===id&&/^[a-f0-9]{64}$/.test(x.hash)&&typeof x.anchor==='string').length===1),'PATH_INVENTORY');
 const get=id=>p.candidatePaths.find(x=>x.id===id).strategy;
 guard(get('user-command-executor')==='WORKER_OWNS_BEFORE_DB_CLAIM'&&get('group-executor')==='IN_PROCESS_BODY_UNDER_CALLER_OWNERSHIP'&&get('gateway-attendance')==='WRAPPER_OWNS_CHILD_LIFETIME'&&get('heartbeat')==='WRAPPER_OWNS_CHILD_LIFETIME'&&get('prod-sync-chain')==='EXISTING_OWNER_CHILD_LIFETIME'&&get('snapshot-readonly')==='EXISTING_OWNER_IN_PROCESS','LOCK_TOPOLOGY');
 return {result:'SOURCE_PLAN_VALIDATED',digest:sha(p),paths:6,actualDeviceExclusivity:false,executionAuthorized:false};
}
function createFixtureCoordinator({mode,lock,trace}){
 guard(mode==='FIXTURE_ONLY'&&typeof lock?.tryAcquire==='function'&&typeof lock?.release==='function'&&Array.isArray(trace),'FIXTURE_ONLY');
 validatePlan();const live=new WeakMap();let halted=false;
 function enter(route){
  guard(!halted,'AMBIGUOUS_HOLD');
  const owner=randomUUID(),r=lock.tryAcquire(owner);
  if(r==='BUSY'){trace.push([route,'BUSY_SKIP']);return null}
  if(r==='ABANDONED'){halted=true;lock.release(owner);trace.push([route,'ABANDONED_HOLD']);return null}
  guard(r==='ACQUIRED','LOCK_UNKNOWN');const capability=Object.freeze({});live.set(capability,{owner,route});trace.push([route,'LOCK_ACQUIRED']);return capability;
 }
 function verify(cap){const x=live.get(cap);guard(x&&lock.isOwner(x.owner),'NO_LOCK_CAPABILITY');return x}
 const io=async(cap,fn)=>{const {route}=verify(cap);trace.push([route,'IO_BEGIN']);try{return await fn()}finally{verify(cap);trace.push([route,'IO_END'])}};
 async function run(route,{claim,body,groupBody}={}){
  guard(required.includes(route)||route==='qa','UNREGISTERED_CALLER');
  guard(route!=='group-executor','NESTED_GROUP_ENTRY_FORBIDDEN');
  const cap=enter(route);if(!cap)return {result:halted?'HOLD':'BUSY_NO_IO',executionAuthorized:false};
  try{
   if(route==='user-command-executor'){
    guard(typeof claim==='function','CLAIM_REQUIRED');verify(cap);
    trace.push([route,'CLAIM_AFTER_LOCK']);const job=await claim();
    if(!job)return {result:'NO_JOB',executionAuthorized:false};
    guard(['GROUP','USER'].includes(job.kind),'UNKNOWN_JOB');
    if(job.kind==='GROUP'){guard(typeof groupBody==='function','GROUP_BODY_REQUIRED');trace.push([route,'GROUP_IN_PROCESS']);await io(cap,()=>groupBody(job))}
    else {guard(typeof body==='function','USER_BODY_REQUIRED');await io(cap,()=>body(job))}
   }else{guard(typeof body==='function','BODY_REQUIRED');await io(cap,body)}
   return {result:'FIXTURE_COORDINATED',executionAuthorized:false};
  }catch(e){halted=true;trace.push([route,'ERROR_HOLD']);throw e}
  finally{const {owner}=verify(cap);live.delete(cap);lock.release(owner);trace.push([route,'LOCK_RELEASED'])}
 }
 return {run,status:()=>({halt:halted,actualDispatch:false})};
}
// The real path deliberately does not exist; fixture callbacks cannot invoke it.
function actualDispatch(){throw Error('ACTUAL_SHARED_MUTEX_NOT_DEPLOYED')}
module.exports={validatePlan,createFixtureCoordinator,actualDispatch,required};
