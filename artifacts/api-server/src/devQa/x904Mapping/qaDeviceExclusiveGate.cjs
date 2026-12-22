// Source preparation only: actual observed source coverage fails closed.
// No device SDK, no network, no actual mutex, no process invocation.
const {sha,flows,serial,candidate,pair,executor}=require('./qaPhysicalLifecycleEvidence.fixture-contract.cjs');
const audit=require('./qaDeviceCoverageAudit.json');
const {verifyActualReadiness}=require('./qaExclusiveAdapter.cjs');
const root=require('./qaAckSignerReadiness.json');
const required=['snapshot-readonly','group-executor','gateway-attendance','user-command-executor','prod-sync-chain','heartbeat'];
const guard=(x,c)=>{if(!x)throw Error(c)};
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
function actualPreflight(){
 verifyActualReadiness(root);
 guard(audit.scope==='PREPARATION_ONLY'&&audit.serial===serial&&audit.reviewHead==='fbb62f60ac36055a36e52ebfc2d0ef7c729574e7'&&audit.reviewId===6458439779&&audit.actualDeviceLockAcquired===false&&audit.actualCommands===0,'AUDIT');
 guard(audit.paths.length===required.length&&required.every(id=>audit.paths.filter(p=>p.id===id&&hex(p.hash)).length===1)&&audit.paths.find(p=>p.id==='group-executor').hash===executor,'AUDIT_COVERAGE');
 // Source references are NOT device exclusivity proof. No configuration
 // switch can turn this module into a physical dispatcher.
 return Object.freeze({result:'ACTUAL_DEVICE_EXCLUSIVITY_HOLD',sourceAudit:'PASS',rootReadiness:'PASS',coverageDigest:sha(audit),unproven:audit.paths.filter(p=>p.coverage==='UNPROVEN').map(p=>p.id),completeCallerInventory:audit.completeCallerInventory,physicalAcceptance:false,executionAuthorized:false,actualCommands:0});
}
function evaluateFixtureCoverage(x){
 guard(exact(x,['mode','serial','completeInventory','paths','mutex','nonBlocking','abandonedRejected','nonTargetUnchanged','workerUnchanged','prodUnchanged'])&&x.mode==='FIXTURE_ONLY'&&x.serial===serial&&x.completeInventory===true&&x.mutex==='LOCAL_FIXTURE_ONLY'&&x.nonBlocking===true&&x.abandonedRejected===true&&x.nonTargetUnchanged===true&&x.workerUnchanged===true&&x.prodUnchanged===true,'COVERAGE_GATE');
 guard(Array.isArray(x.paths)&&x.paths.length===required.length&&required.every(id=>x.paths.filter(p=>exact(p,['id','sourceHash','acquireBeforeIO','releaseAfterIO','noBypass','proofType'])&&p.id===id&&hex(p.sourceHash)&&p.acquireBeforeIO===true&&p.releaseAfterIO===true&&p.noBypass===true&&p.proofType==='FIXTURE_TRACE').length===1),'CALLER_COVERAGE');
 return {result:'FIXTURE_COVERAGE_PASS',physicalAcceptance:false,executionAuthorized:false};
}
function normalizeFixtureExecutor({mode,lease,localIdentity,result,exclusiveTrace}){
 guard(mode==='FIXTURE_ONLY','ACTUAL_EXECUTION_HOLD');
 evaluateFixtureCoverage(exclusiveTrace);
 guard(exact(lease,['caseId','caseDigest','flow','kind','identityRef','serial','candidate','pairDigest','executorHash','leaseId','commandId','action','before','after','dispatchAuthorized'])&&uuid(lease.caseId)&&hex(lease.caseDigest)&&Object.hasOwn(flows,lease.flow)&&lease.kind===flows[lease.flow]&&hex(lease.identityRef)&&lease.serial===serial&&lease.candidate===candidate&&lease.pairDigest===pair&&lease.executorHash===executor&&uuid(lease.leaseId)&&uuid(lease.commandId)&&lease.leaseId!==lease.commandId&&lease.dispatchAuthorized===false,'LEASE_BINDING');
 guard((lease.action==='ACTIVATE_USER'&&lease.before===2&&lease.after===1)||(lease.action==='SUSPEND_USER'&&lease.before===1&&lease.after===2),'TRANSITION');
 guard(exact(localIdentity,['identityRef','uid','qaOnly','role','enabled','nonTargetUnchanged'])&&localIdentity.identityRef===lease.identityRef&&Number.isSafeInteger(localIdentity.uid)&&localIdentity.uid>0&&localIdentity.qaOnly===true&&localIdentity.role===0&&localIdentity.enabled===true&&localIdentity.nonTargetUnchanged===true,'RESOLVER');
 const r=result;
 guard(exact(r,['readBackConfirmed','deviceUid','beforeCount','afterCount','beforeGroup','afterGroup','enabledAfter','accessBlockedByGroup','errorCode'])&&r.readBackConfirmed===true&&r.deviceUid===localIdentity.uid&&Number.isSafeInteger(r.beforeCount)&&r.beforeCount>=2&&r.beforeCount===r.afterCount&&r.beforeGroup===lease.before&&r.afterGroup===lease.after&&r.enabledAfter===true&&r.accessBlockedByGroup===(lease.after===2)&&r.errorCode===null,'EXECUTOR_READBACK');
 // Normalize shape only. Existing executor response does not carry command ID
 // or cryptographic provenance. This is not an actual signed ACK.
 return {result:'FIXTURE_EXECUTOR_SHAPE_PASS',leaseDigest:sha(lease),caseDigest:lease.caseDigest,commandId:lease.commandId,group:lease.after,physicalAcceptance:false,executionAuthorized:false};
}
function actualDispatch(){throw Error('ACTUAL_DEVICE_EXCLUSIVITY_HOLD_NO_TRANSPORT')}
module.exports={actualPreflight,evaluateFixtureCoverage,normalizeFixtureExecutor,actualDispatch,required};
