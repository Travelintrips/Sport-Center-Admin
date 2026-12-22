const {generateKeyPairSync,sign,createHash}=require('crypto'),assert=require('assert/strict');
const {verifier,sha,project,candidate,serial}=require('./qaConnectorEnrollment.cjs'),{canon}=require('./qaRegistryConnectorWitness.cjs'),{sql}=require('./qaConnectorEnrollmentSql.cjs');
const roots=Object.fromEntries(['observer','registry'].map(k=>[k,generateKeyPairSync('ed25519')]));
const v=verifier(Object.fromEntries(Object.entries(roots).map(([k,x])=>[k,x.publicKey.export({format:'der',type:'spki'}).toString('base64')])));
const now=Date.now(), t=new Date(now-5000).toISOString(), head='1'.repeat(40), d='2'.repeat(64);
const signAs=(k,domain,payload)=>({payload,signature:sign(null,Buffer.from(domain+'\0'+canon(payload)),roots[k].privateKey).toString('base64url'),fingerprint:v.fps[k]});
function proof(at=t,ref='5'){
 const p={scope:'DEV_QA_OBSERVER_ROSTER_ONLY',serialGuard:serial,sourceScriptSha256:'44bf88136fabffd6d8ff480afb33cf1efef1dde933d7a35c03182cdf8d7cb16b',observedAt:at,evaluatedAt:at,rosterDigest:d,count:2,complete:2,unique:2,group1:0,group2:2,other:0,slots:['PIN','VIS'].map(k=>({slot:'QA-X904-'+k,matches:1,group2Role0Enabled:1})),deviceReadsInitiated:0,deviceCommands:0};
 const observer=signAs('observer','SC-X904-QA-OBSERVER-SNAPSHOT-V1',p);
 const q={scope:'DEV_QA_CONNECTOR_WITNESS_V1',provenance:'AUTHENTICATED_SUPABASE_CONNECTOR_FORWARDED_BY_ORCHESTRATOR',projectRef:'nzdweipzckfszczzqtuw',directDbAuthenticated:false,serial,candidate,observerDigest:sha(observer),aggregateDigest:d,challenge:d,observedAt:at,registryObservedAt:at,witnessedAt:at,rosterDigest:d,complete:2,group1:0,group2:2,slots:['PIN','VIS'].map((k,i)=>({slot:'QA-X904-'+k,kind:k,identityRef:'sha256:'+(i?'6':ref).repeat(64),group:2,role:0,enabled:true,conflicts:0})),ownerReviewRequired:true,permanentMappingWritten:false};
 return {observer,registryWitness:signAs('registry','SC-X904-QA-CONNECTOR-WITNESS-V1',q)};
}

const {createRuntime,makeReadQuery,scope,flows}=require('./qaConnectorRuntime.cjs');
const pub=Object.fromEntries(Object.entries(roots).map(([k,x])=>[k,x.publicKey.export({format:'der',type:'spki'}).toString('base64')]));
const e=proof(),p=v.proof(e,now,true),enrollment={pr:961,head:'2e3fefd7cf8c3105ffd32567df95c544f9447eb0',reviewId:6457246036,pairDigest:p.pairDigest,approvalDigest:d,reviewedProofDigest:d};
const r={read_only:'on',isolation:'repeatable read',evaluated_at:new Date(now).toISOString(),rows:1,evidence_rows:0,case_rows:0,active_memberships:0,dormant_roles:4,provenance:'DEV_CONNECTOR_ATTESTATION',pair_digest:p.pairDigest,approval_digest:d,reviewed_proof_digest:d,review_pr:961,review_id:6457246036,review_head:enrollment.head,accepted_at:t,binding_exact:true};
const base={scope,target:project,workerMode:'disabled',physicalMode:'disabled',roots:pub,evidence:e,enrollment,readback:r,now:()=>now};
const caseRef=i=>'QA_RUNTIME_CASE:00000000-0000-4000-8000-'+String(i).padStart(12,'0');
(async()=>{
 let n=0;const svc=createRuntime(base);assert.equal((await svc.status()).status,200);n++;
 let refs={};
 for(const [flow,kind] of Object.entries(flows)){const a=await svc.resolve({flow,kind,caseRef:caseRef(n)});assert.equal(a.status,200);assert.equal(a.body.slot,'QA-X904-'+kind);assert.equal(a.body.bookingWritesEnabled,false);assert.equal(a.body.physicalAcceptance,false);assert.equal(a.body.workerEnabled,false);assert.equal(a.body.physicalCommandsEnabled,false);if(refs[kind])assert.equal(refs[kind],a.body.identityRef);refs[kind]=a.body.identityRef;n++}
 assert.notEqual(refs.PIN,refs.VIS);n++;
 assert.equal((await svc.resolve({flow:'ADMIN_PIN',kind:'PIN',caseRef:caseRef(1)})).status,409);n++;
 for(const x of [{flow:'ADMIN_PIN',kind:'VIS',caseRef:caseRef(22)},{flow:'UNKNOWN',kind:'PIN',caseRef:caseRef(22)},{flow:'ADMIN_PIN',kind:'PIN',caseRef:'raw'},{flow:'ADMIN_PIN',kind:'PIN',caseRef:caseRef(22),extra:true}]){assert.equal((await svc.resolve(x)).status,400);n++}
 for(const a of [{workerMode:'enabled'},{physicalMode:'enabled'},{target:'PROD'},{readback:{...r,binding_exact:false}},{readback:{...r,read_only:'off'}},{readback:{...r,case_rows:1}},{readback:{...r,active_memberships:1}},{readback:{...r,dormant_roles:3}},{readback:{...r,review_head:'a'.repeat(40)}},{readback:{...r,evaluated_at:new Date(now-31000).toISOString()}},{enrollment:{...enrollment,pairDigest:'a'.repeat(64)}},{evidence:proof(new Date(now-301000).toISOString())}]){assert.throws(()=>createRuntime({...base,...a}));n++}
 let clock=now;const late=createRuntime({...base,now:()=>clock});clock+=31000;assert.equal((await late.resolve({flow:'ADMIN_PIN',kind:'PIN',caseRef:caseRef(31)})).status,409);n++;
 assert.match(makeReadQuery(p,enrollment),/REPEATABLE READ READ ONLY/);assert.throws(()=>makeReadQuery({...p,pair:{PIN:"bad",VIS:p.pair.VIS}},enrollment));n++;
 console.log('CONNECTOR_RUNTIME '+n+'/'+n+' PASS');
})().catch(e=>{console.error(e.message);process.exitCode=1});
