const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),c=require('node:crypto');
const {canon}=require('./qaRegistryConnectorWitness.cjs');
const {flows,serial,candidate,pair,executor,sha}=require('./qaPhysicalLifecycleEvidence.fixture-contract.cjs');
const {verifyActualReadiness,createFixtureAdapter,actualDispatch,domains}=require('./qaExclusiveAdapter.cjs');
const actual=require('./qaAckSignerReadiness.json'),request=c.generateKeyPairSync('ed25519'),signer=c.generateKeyPairSync('ed25519');
const now=Date.now(),iso=t=>new Date(t).toISOString(),runId=c.randomUUID();
const envelope=p=>({payload:p,signature:c.sign(null,Buffer.from(domains.request+'\0'+canon(p)),request.privateKey).toString('base64url')});
const lease=(flow='ADMIN_PIN',action='ACTIVATE_USER')=>({mode:'FIXTURE_ONLY',runId,caseId:c.randomUUID(),caseDigest:sha(flow),flow,kind:flows[flow],identityRef:sha(flows[flow]),serial,candidate,pairDigest:pair,sourceHash:executor,commandId:c.randomUUID(),leaseId:c.randomUUID(),action,before:action==='ACTIVATE_USER'?2:1,after:action==='ACTIVATE_USER'?1:2,issuedAt:iso(now-1000),expiresAt:iso(now+20000),ownerFixtureApproved:true,qaOnly:true,workerEnabled:false,operationalWrites:false,freshIdentity:true,nonTargetUnchanged:true,exclusiveWindow:true,group2CannotUnlock:true});
const result=p=>({mode:'FIXTURE_ONLY',serial,identityRef:p.identityRef,commandId:p.commandId,leaseId:p.leaseId,action:p.action,before:p.before,after:p.after,sdkSetSucceeded:true,readBackConfirmed:true,targetOnly:true,sourceHash:executor,dryRun:false,result:'SIMULATED_READBACK'});
let pass=0;
async function withAdapter(fn,transport=async p=>result(p)){const d=fs.mkdtempSync(path.join(os.tmpdir(),'sc-x904-fixture-'));try{await fn(createFixtureAdapter({mode:'FIXTURE_ONLY',fixtureDirectory:d,requestPublic:request.publicKey,fixturePrivate:signer.privateKey,clock:()=>now,transport}),d);pass++}finally{fs.rmSync(d,{recursive:true,force:true})}}
(async()=>{
 assert.equal(verifyActualReadiness(actual).result,'ACTUAL_SIGNER_ROOT_POP_PASS');pass++;
 for(const changes of [{challenge:'a'.repeat(64)},{ackIssued:true},{fingerprint:'a'.repeat(64)},{reviewId:1},{sourceHash:'a'.repeat(64)},{proof:'a'.repeat(86)}]){assert.throws(()=>verifyActualReadiness({...actual,...changes}));pass++}
 assert.throws(actualDispatch,/ACTUAL_EXECUTION_HOLD/);pass++;
 assert.throws(()=>createFixtureAdapter({mode:'ACTUAL'}),/ACTUAL_EXECUTION_HOLD/);pass++;
 await withAdapter(async(a,d)=>{for(const f of Object.keys(flows)){for(const action of ['ACTIVATE_USER','SUSPEND_USER']){const p=lease(f,action),ack=await a.run(envelope(p));assert.equal(ack.payload.physicalAcceptance,false);assert.equal(ack.payload.executionAuthorized,false);assert.equal(ack.payload.commandId,p.commandId);assert.ok(c.verify(null,Buffer.from(domains.ack+'\0'+canon(ack.payload)),signer.publicKey,Buffer.from(ack.signature,'base64url')))}}assert.equal(fs.readdirSync(d).filter(x=>x.startsWith('receipt-')).length,12)});
 const bad=[{mode:'ACTUAL'},{serial:'wrong'},{sourceHash:'a'.repeat(64)},{pairDigest:'a'.repeat(64)},{identityRef:'wrong'},{kind:'VIS'},{workerEnabled:true},{operationalWrites:true},{qaOnly:false},{ownerFixtureApproved:false},{freshIdentity:false},{nonTargetUnchanged:false},{exclusiveWindow:false},{group2CannotUnlock:false},{before:1},{expiresAt:iso(now-1)},{issuedAt:iso(now+1000)}];
 for(const changes of bad)await withAdapter(async a=>{await assert.rejects(()=>a.run(envelope({...lease(),...changes})))},async()=>{throw Error('Unexpected transport')});
 await withAdapter(async a=>{const p=lease();await a.run(envelope(p));await assert.rejects(()=>a.run(envelope(p)),/REPLAY/);await assert.rejects(()=>a.run(envelope({...lease(),commandId:p.commandId})),/REPLAY/)});
 let release;const pause=new Promise(r=>release=r);await withAdapter(async a=>{const p=a.run(envelope(lease()));await assert.rejects(()=>a.run(envelope(lease())),/EEXIST/);release();await p},async p=>{await pause;return result(p)});
 for(const changes of [{readBackConfirmed:false},{sdkSetSucceeded:false},{dryRun:true},{after:2},{result:'HTTP_ACK'},{commandId:c.randomUUID()},{targetOnly:false}]){
  await withAdapter(async(a,d)=>{await assert.rejects(()=>a.run(envelope(lease())),/RESULT_REJECTED/);assert.ok(fs.existsSync(path.join(d,'halt.json')));await assert.rejects(()=>a.run(envelope(lease())),/AMBIGUOUS_HOLD/);assert.equal(fs.readdirSync(d).filter(x=>x.startsWith('receipt-')).length,0)},async p=>({...result(p),...changes}));
 }
 await withAdapter(async(a,d)=>{await assert.rejects(()=>a.run(envelope(lease())),/TRANSPORT_TIMEOUT/);assert.ok(fs.existsSync(path.join(d,'halt.json')));await assert.rejects(()=>a.run(envelope(lease())),/AMBIGUOUS_HOLD/)},async()=>{throw Error('TRANSPORT_TIMEOUT')});
 console.log('ACK_AND_EXCLUSIVE_ADAPTER_FIXTURE '+pass+'/'+pass+' PASS; simulated transitions=12; actualDispatch=HOLD; actualACK=0');
})().catch(e=>{console.error(e);process.exitCode=1});
