// Preparation only: actual root readiness + isolated fixture adapter.
// This module has no SDK/HTTP/database/worker integration or actual dispatch.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {canon}=require('./qaRegistryConnectorWitness.cjs');
const {flows,serial,candidate,pair,executor,sha}=require('./qaPhysicalLifecycleEvidence.fixture-contract.cjs');
const head='541b7daf9d7f977691bbeb49b93857e7e7c76622',ownerReview=6458191149;
const expectedFingerprint='988501090b6b85cec7252cd4ab3ae4eefd2f88f174c6d996b9e92d25b8bd8890';
const guard=(x,c)=>{if(!x)throw Error(c)};
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
function verifyActualReadiness(p){
 guard(exact(p,['role','publicDer','fingerprint','proof','challenge','reviewedHead','reviewId','sourceHash','deviceSerial','storage','ackIssued']),'READINESS_SCHEMA');
 const k=crypto.createPublicKey({key:Buffer.from(p.publicDer,'base64'),format:'der',type:'spki'});
 const fp=crypto.createHash('sha256').update(k.export({format:'der',type:'spki'})).digest('hex');
 guard(p.role==='QA_ACK_READINESS_ONLY'&&p.reviewedHead===head&&p.reviewId===ownerReview&&p.sourceHash===executor&&p.deviceSerial===serial&&p.storage==='DPAPI_CURRENT_USER_PROTECTED_ACL'&&p.ackIssued===false&&hex(p.challenge)&&p.fingerprint===fp&&fp===expectedFingerprint&&k.asymmetricKeyType==='ed25519','READINESS_ROOT');
 guard(crypto.verify(null,Buffer.from('SC-X904-QA-ACK-SIGNER-READINESS-V1|'+p.challenge+'|'+head),k,Buffer.from(p.proof,'base64url')),'READINESS_SIGNATURE');
 return {result:'ACTUAL_SIGNER_ROOT_POP_PASS',fingerprint:fp,ackIssued:false,physicalAcceptance:false,executionAuthorized:false};
}
const domains={request:'SC-X904-QA-LEASE-FIXTURE-V1',ack:'SC-X904-QA-ADAPTER-ACK-FIXTURE-V1'};
function verifyEnvelope(e,key,domain){guard(exact(e,['payload','signature'])&&crypto.verify(null,Buffer.from(domain+'\0'+canon(e.payload)),key,Buffer.from(e.signature,'base64url')),'FIXTURE_SIGNATURE');return e.payload}
function durableWrite(file,value){const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
function createFixtureAdapter({mode,fixtureDirectory,requestPublic,fixturePrivate,transport,clock=Date.now}){
 guard(mode==='FIXTURE_ONLY','ACTUAL_EXECUTION_HOLD');
 guard(typeof fixtureDirectory==='string'&&path.basename(fixtureDirectory).startsWith('sc-x904-fixture-')&&fs.realpathSync(fixtureDirectory)===fixtureDirectory&&fs.statSync(fixtureDirectory).isDirectory(),'FIXTURE_DIRECTORY');
 guard(typeof transport==='function'&&requestPublic?.asymmetricKeyType==='ed25519'&&fixturePrivate?.asymmetricKeyType==='ed25519','FIXTURE_KEYS');
 const signer=crypto.createPublicKey(fixturePrivate),fingerprint=k=>crypto.createHash('sha256').update(k.export({format:'der',type:'spki'})).digest('hex');
 guard(fingerprint(signer)!==expectedFingerprint&&fingerprint(signer)!==fingerprint(requestPublic),'FIXTURE_KEYS_NOT_INDEPENDENT');
 // Global fixture lock held until result durably recorded. On ambiguous failure leave
 // lease consumed + halt marker; no auto retry, no auto rollback or execution.
 return Object.freeze({async run(e){
  const p=verifyEnvelope(e,requestPublic,domains.request),now=clock();
  guard(exact(p,['mode','runId','caseId','caseDigest','flow','kind','identityRef','serial','candidate','pairDigest','sourceHash','commandId','leaseId','action','before','after','issuedAt','expiresAt','ownerFixtureApproved','qaOnly','workerEnabled','operationalWrites','freshIdentity','nonTargetUnchanged','exclusiveWindow','group2CannotUnlock']),'LEASE_SCHEMA');
  guard(p.mode==='FIXTURE_ONLY'&&uuid(p.runId)&&uuid(p.caseId)&&uuid(p.commandId)&&uuid(p.leaseId)&&p.commandId!==p.leaseId&&hex(p.caseDigest)&&hex(p.identityRef)&&Object.hasOwn(flows,p.flow)&&p.kind===flows[p.flow]&&p.serial===serial&&p.candidate===candidate&&p.pairDigest===pair&&p.sourceHash===executor&&p.ownerFixtureApproved===true&&p.qaOnly===true&&p.workerEnabled===false&&p.operationalWrites===false&&p.freshIdentity===true&&p.nonTargetUnchanged===true&&p.exclusiveWindow===true&&p.group2CannotUnlock===true,'LEASE_SCOPE');
  const issued=Date.parse(p.issuedAt),expiry=Date.parse(p.expiresAt);guard(Number.isFinite(issued)&&Number.isFinite(expiry)&&issued<=now&&expiry>now&&expiry-issued<=30000,'LEASE_EXPIRED');
  guard((p.action==='ACTIVATE_USER'&&p.before===2&&p.after===1)||(p.action==='SUSPEND_USER'&&p.before===1&&p.after===2),'TRANSITION');
  const lock=path.join(fixtureDirectory,'exclusive.lock'),halt=path.join(fixtureDirectory,'halt.json'),lease=path.join(fixtureDirectory,'lease-'+p.leaseId+'.json'),command=path.join(fixtureDirectory,'command-'+p.commandId+'.json');
  guard(!fs.existsSync(halt),'AMBIGUOUS_HOLD');
  durableWrite(lock,{leaseId:p.leaseId});
  let dispatched=false;
  try{
   guard(!fs.existsSync(halt)&&!fs.existsSync(lease)&&!fs.existsSync(command),'REPLAY_OR_HOLD');
   durableWrite(lease,{caseDigest:p.caseDigest,commandId:p.commandId,state:'CONSUMED_FIXTURE'});
   durableWrite(command,{leaseId:p.leaseId,caseDigest:p.caseDigest,state:'CONSUMED_FIXTURE'});
   guard(clock()<expiry,'LEASE_EXPIRED');
   dispatched=true;const r=await transport(Object.freeze({...p}));
   guard(exact(r,['mode','serial','identityRef','commandId','leaseId','action','before','after','sdkSetSucceeded','readBackConfirmed','targetOnly','sourceHash','dryRun','result'])&&r.mode==='FIXTURE_ONLY'&&r.serial===p.serial&&r.identityRef===p.identityRef&&r.commandId===p.commandId&&r.leaseId===p.leaseId&&r.action===p.action&&r.before===p.before&&r.after===p.after&&r.sdkSetSucceeded===true&&r.readBackConfirmed===true&&r.targetOnly===true&&r.sourceHash===executor&&r.dryRun===false&&r.result==='SIMULATED_READBACK'&&clock()<expiry,'RESULT_REJECTED');
   const payload={mode:'FIXTURE_ONLY',runId:p.runId,caseDigest:p.caseDigest,identityRef:p.identityRef,serial,commandId:p.commandId,leaseId:p.leaseId,action:p.action,before:p.before,after:p.after,transportResult:'SIMULATED_READBACK',resultDigest:sha(r),physicalAcceptance:false,executionAuthorized:false};
   const ack={payload,signature:crypto.sign(null,Buffer.from(domains.ack+'\0'+canon(payload)),fixturePrivate).toString('base64url')};
   durableWrite(path.join(fixtureDirectory,'receipt-'+p.commandId+'.json'),ack);
   return ack;
  }catch(e){if(dispatched&&!fs.existsSync(halt))durableWrite(halt,{caseDigest:p.caseDigest,commandId:p.commandId,reason:'AMBIGUOUS_FIXTURE_RESULT',automaticRetry:false});throw e}
  finally{fs.unlinkSync(lock)}
 }});
}
function actualDispatch(){throw Error('ACTUAL_EXECUTION_HOLD_NO_TRANSPORT')}
module.exports={verifyActualReadiness,createFixtureAdapter,actualDispatch,domains};
