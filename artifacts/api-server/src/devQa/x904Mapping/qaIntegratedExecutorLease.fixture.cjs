// Source-only integration. Actual signer is only verified for readiness;
// never available as a signing key. Only the typed mock bridge can run.
const c=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {canon}=require('./qaRegistryConnectorWitness.cjs');
const {flows,serial,candidate,pair,executor,sha}=require('./qaPhysicalLifecycleEvidence.fixture-contract.cjs');
const {openFixtureLedger,domain,head,review}=require('./qaLeaseEvidence.cjs');
const actualRoot=require('./qaAckSignerReadiness.json'),witness=require('./qaIntegrationSignerWitness.json');
const {verifyActualReadiness}=require('./qaExclusiveAdapter.cjs');
const guard=(x,e)=>{if(!x)throw Error(e)};
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const ownerHead='570a3c33104ab0aa599e4d18f9525cc64aa8d239',ownerReview=6459483568;
const sign=(p,key,d)=>({payload:p,signature:c.sign(null,Buffer.from(d+'\0'+canon(p)),key).toString('base64url')});
const fingerprint=k=>c.createHash('sha256').update(k.export({format:'der',type:'spki'})).digest('hex');
function verifyWitness(w,expectedChallenge,now){
 verifyActualReadiness(actualRoot);
 guard(exact(w,['payload','proof','fingerprint'])&&exact(w.payload,['domain','challenge','reviewHead','reviewId','sourceHash','issuedAt','ackIssued','dispatchAuthorized']),'WITNESS_SCHEMA');
 const p=w.payload,k=c.createPublicKey({key:Buffer.from(actualRoot.publicDer,'base64'),format:'der',type:'spki'});
 guard(p.domain==='SC-X904-QA-INTEGRATION-READINESS-V3'&&/^[a-f0-9]{64}$/.test(expectedChallenge)&&p.challenge===expectedChallenge&&p.reviewHead===ownerHead&&p.reviewId===ownerReview&&p.sourceHash===executor&&p.ackIssued===false&&p.dispatchAuthorized===false&&w.fingerprint===fingerprint(k)&&w.fingerprint===actualRoot.fingerprint,'WITNESS_SCOPE');
 const age=now-Date.parse(p.issuedAt);guard(Number.isFinite(age)&&age>=0&&age<=300000,'WITNESS_FRESHNESS');
 guard(typeof w.proof==='string'&&/^[A-Za-z0-9_-]{86}$/.test(w.proof)&&c.verify(null,Buffer.from(JSON.stringify(p)),k,Buffer.from(w.proof,'base64url')),'WITNESS_SIGNATURE');
 return {readiness:true,actualAck:false,dispatchAuthorized:false};
}
function fixtureBridge(l){
 guard(process.platform==='win32','WINDOWS_FIXTURE_ONLY');
 const r=cp.spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-File',path.join(__dirname,'qaExecutorLibraryBridge.fixture.ps1')],{input:JSON.stringify(l),encoding:'utf8',timeout:15000,windowsHide:true,maxBuffer:65536});
 guard(r.status===0&&!r.error,'BRIDGE_FAILED_HOLD');
 return JSON.parse(r.stdout.trim());
}
function validateResult(l,r){
 guard(exact(r,['mode','commandId','leaseId','sourceHash','legacyProjection','mockPersistedState','mockGroup','mockWrites','result','actualCommands'])&&r.mode==='FIXTURE_ONLY'&&r.commandId===l.commandId&&r.leaseId===l.leaseId&&r.sourceHash===executor&&r.legacyProjection==='MOCK_ACK_SUCCESS'&&r.mockPersistedState==='completed'&&r.mockGroup===l.after&&r.mockWrites===1&&r.actualCommands===0,'PROJECTION_OR_STATE');
 const b=r.result;
 guard(exact(b,['readBackConfirmed','deviceUid','beforeCount','afterCount','beforeGroup','afterGroup','enabledAfter','accessBlockedByGroup','errorCode'])&&b.readBackConfirmed===true&&b.deviceUid===1234&&Number.isSafeInteger(b.beforeCount)&&b.beforeCount===2&&b.afterCount===b.beforeCount&&b.beforeGroup===l.before&&b.afterGroup===l.after&&l.before!==l.after&&b.enabledAfter===true&&b.accessBlockedByGroup===(l.after===2)&&b.errorCode===null,'EXACT_TRANSITION');
 return b;
}
const boundCaseDigest=(flow,caseId)=>sha({flow,caseId,reviewHead:ownerHead,reviewId:ownerReview,witnessDigest:sha(witness)});
function openIntegration(dir,{mode,request,ack,observer,clock=Date.now,bridge=fixtureBridge}){
 guard(mode==='FIXTURE_ONLY','ACTUAL_EXECUTION_HOLD');
 // Historical proof is validated at its recorded time for reproducibility only.
 // Fresh readiness verification is separately required at actual evaluation.
 verifyWitness(witness,witness.payload.challenge,Date.parse(witness.payload.issuedAt));
 const fp=[request,ack,observer].map(x=>{guard(x.privateKey.asymmetricKeyType==='ed25519'&&fingerprint(c.createPublicKey(x.privateKey))===fingerprint(x.publicKey),'KEY_PAIR');return fingerprint(x.publicKey)});
 guard(new Set(fp).size===3&&!fp.includes(actualRoot.fingerprint),'ROOT_ISOLATION');
 const ledger=openFixtureLedger(dir,request.publicKey,clock);
 const iso=t=>new Date(t).toISOString();
 return {run(envelope){
  const l=envelope.payload;
  guard(l.mode==='FIXTURE_ONLY'&&l.dispatchAuthorized===false,'ACTUAL_EXECUTION_HOLD');
  guard(l.caseDigest===boundCaseDigest(l.flow,l.caseId),'REVIEW_WITNESS_BINDING');
  ledger.reserve(envelope); // signed, scope, fresh, durable exclusive one-use reservation
  const sent=clock();guard(sent>=Date.parse(l.issuedAt)&&sent<Date.parse(l.expiresAt),'PRE_CALL_LEASE_EXPIRED');
  const r=bridge(Object.freeze({...l}));const at=clock();guard(at>=sent&&at<Date.parse(l.expiresAt),'POST_CALL_LEASE_EXPIRED');
  const b=validateResult(l,r),base=Object.fromEntries(['runId','caseId','caseDigest','serial','identityRef','commandId','leaseId'].map(k=>[k,l[k]]));
  const a=sign({...base,mode:'FIXTURE_ONLY',action:l.action,before:l.before,after:l.after,sourceHash:executor,sentAt:iso(sent),ackAt:iso(at),sdkSetSucceeded:true,readBackConfirmed:true,targetOnly:true,dryRun:false,result:'SIMULATED_READBACK',leaseDigest:sha(l)},ack.privateKey,domain.fixtureAck);
  // This is a synthetic independent-key observation of mock state, not a physical observer.
  const o=sign({...base,mode:'FIXTURE_ONLY',observedAt:iso(clock()),ackDigest:sha(a),group:r.mockGroup,complete:true,unique:true,count:b.afterCount,role:0,enabled:b.enabledAfter,nonTargetUnchanged:true,other:0},observer.privateKey,domain.fixtureObservation);
  const prior=ledger.status().complete;
  const result=ledger.complete(l,a,o,{ackKey:ack.publicKey,observerKey:observer.publicKey});
  const st=ledger.status();guard(result.result==='FIXTURE_ACK_VALIDATED'&&st.complete===prior+1&&st.gate.active===null&&st.gate.halt===0,'PERSISTED_COMPLETION_HOLD');
  return {result:'INTEGRATED_FIXTURE_PASS',ackDigest:result.ackDigest,observationDigest:result.observationDigest,actualAck:false,physicalAcceptance:false};
 },status:()=>ledger.status(),close:()=>ledger.close()};
}
function createFixtureLease(flow,action,caseId,runId,now){
 guard(Object.hasOwn(flows,flow),'FLOW');
 return {mode:'FIXTURE_ONLY',runId,caseId,caseDigest:boundCaseDigest(flow,caseId),flow,kind:flows[flow],identityRef:sha(flows[flow]),serial,candidate,pairDigest:pair,sourceHash:executor,commandId:c.randomUUID(),leaseId:c.randomUUID(),action,before:action==='ACTIVATE_USER'?2:1,after:action==='ACTIVATE_USER'?1:2,issuedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+29000).toISOString(),prepReviewHead:head,prepReviewId:review,dispatchAuthorized:false};
}
module.exports={openIntegration,createFixtureLease,sign,verifyWitness,validateResult,witness,fixtureBridge,ownerHead,ownerReview};
