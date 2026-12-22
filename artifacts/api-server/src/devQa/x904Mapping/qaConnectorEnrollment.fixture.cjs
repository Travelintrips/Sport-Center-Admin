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
function input(stable=false){
 const reviewedEvidence=proof(stable?new Date(now-600000).toISOString():t),freshEvidence=stable?proof():reviewedEvidence;
 const p=v.proof(reviewedEvidence,now,!stable),manifest={purpose:'ONE_TIME_CONNECTOR_QA_ENROLLMENT_ONLY',mode:stable?'STABLE_PAIR_FRESH_RECHECK':'EXACT_FRESH_PROOF',project,candidate,serial,reviewedProofDigest:p.proofDigest,pairDigest:p.pairDigest,observerRoot:v.fps.observer,registryRoot:v.fps.registry,createdAt:new Date(now-2000).toISOString(),expiresAt:new Date(now+60000).toISOString(),ownerDesignatedBoth:true,visCustody:true,workerMode:'disabled',physicalMode:'disabled'};
 const review={repository:'Travelintrips/Sport-Center-Admin',pr:999,head,open:true,merged:false,reviewsComplete:true,manifestDigest:sha(manifest),fetchedAt:new Date(now).toISOString(),reviews:[{id:1,authorId:343134351,authorLogin:'bizportal',authorType:'User',state:'APPROVED',commitId:head,submittedAt:new Date(now-1000).toISOString()}]};
 return {reviewedEvidence,freshEvidence,review,manifest,expectedPr:999,expectedHead:head,allowStableReview:stable};
}
let n=0;
const plan=v.authorize(input(),now);assert.equal(plan.provenance,'DEV_CONNECTOR_ATTESTATION');n++;
assert.equal(v.authorize(input(true),now).pairDigest,plan.pairDigest);n++;
for(const f of [x=>x.review.reviews=[],x=>x.review.reviews[0].authorLogin='bot',x=>x.review.reviews[0].commitId='0'.repeat(40),x=>x.review.head='0'.repeat(40),x=>x.review.manifestDigest='0'.repeat(64),x=>x.review.reviewsComplete=false,x=>x.review.fetchedAt=new Date(now-31000).toISOString(),x=>x.review.reviews.push({...x.review.reviews[0],id:2,state:'DISMISSED'}),x=>x.manifest.workerMode='enabled',x=>x.manifest.visCustody=false,x=>x.manifest.expiresAt=new Date(now-1).toISOString(),x=>x.freshEvidence=proof(t,'7'),x=>x.freshEvidence=proof(new Date(now-301000).toISOString()),x=>x.freshEvidence.registryWitness.signature='invalid',x=>x.expectedPr=956,x=>x.allowStableReview=true]){let x=input();f(x);assert.throws(()=>v.authorize(x,now));n++}
let x=input(true);x.freshEvidence=proof(t,'7');assert.throws(()=>v.authorize(x,now));n++;
const q=sql(plan,{target:'DISPOSABLE_QA_ONLY',fixture:true,now});assert(q.includes('FORCE ROW LEVEL SECURITY'));assert(q.includes('SET FALSE, INHERIT FALSE'));n++;
for (const opts of [{target:'PROD'},{target:project,fixture:true}]){assert.throws(()=>sql(plan,opts));n++}
assert.throws(()=>sql({...plan,pair:{...plan.pair,PIN:"x'"}},{target:project,now}));n++;
if(process.argv[2]==='--fixture-sql'){process.stdout.write(q)}else console.log('ENROLLMENT_VERIFIER '+n+'/'+n+' PASS');
