// Host-only zero-device enrollment verifier. Authentication of connector and GitHub
// readbacks is a trusted orchestration responsibility; no arbitrary HTTP inputs.
const {createHash,createPublicKey,verify}=require('crypto');
const {canon}=require('./qaRegistryConnectorWitness.cjs');
const sha=x=>createHash('sha256').update(canon(x)).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const ref=x=>typeof x==='string'&&/^sha256:[a-f0-9]{64}$/.test(x);
const fail=x=>{throw Error(x)};
const candidate='32d9f0174e288dcf7d01d454f1b5b31e846baf7e',serial='TDBD234200545',repo='Travelintrips/Sport-Center-Admin',project='xssrfshdrtdfupgqwfdw';
const roles=['observer','registry'];
const times=(o,w)=>[o.observedAt,o.evaluatedAt,w.registryObservedAt,w.witnessedAt].map(Date.parse);
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
function verifier(roots){
 const keys=Object.fromEntries(roles.map(r=>[r,createPublicKey({key:Buffer.from(roots[r],'base64'),format:'der',type:'spki'})]));
 const fps=Object.fromEntries(roles.map(r=>[r,createHash('sha256').update(keys[r].export({format:'der',type:'spki'})).digest('hex')]));
 if(fps.observer===fps.registry||roles.some(r=>keys[r].asymmetricKeyType!=='ed25519'))fail('ROOTS');
 function proof(e,now,requireFresh){
  if(!exact(e,['observer','registryWitness']))fail('PROOF_SCHEMA');
  const o=e.observer,w=e.registryWitness,p=o?.payload,q=w?.payload;
  for(const [r,a,domain] of [['observer',o,'SC-X904-QA-OBSERVER-SNAPSHOT-V1'],['registry',w,'SC-X904-QA-CONNECTOR-WITNESS-V1']]){
   if(!a||a.fingerprint!==fps[r]||typeof a.signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(a.signature)||!verify(null,Buffer.from(domain+'\0'+canon(a.payload)),keys[r],Buffer.from(a.signature,'base64url')))fail('SIGNATURE');
  }
  if(p.scope!=='DEV_QA_OBSERVER_ROSTER_ONLY'||p.serialGuard!==serial||p.sourceScriptSha256!=='44bf88136fabffd6d8ff480afb33cf1efef1dde933d7a35c03182cdf8d7cb16b'||p.deviceReadsInitiated!==0||p.deviceCommands!==0||!Number.isSafeInteger(p.count)||p.count!==p.complete||p.count!==p.unique||p.other!==0||p.group1+p.group2!==p.count||p.slots?.length!==2||!hex(p.rosterDigest))fail('OBSERVER');
  if(q.scope!=='DEV_QA_CONNECTOR_WITNESS_V1'||q.provenance!=='AUTHENTICATED_SUPABASE_CONNECTOR_FORWARDED_BY_ORCHESTRATOR'||q.projectRef!=='nzdweipzckfszczzqtuw'||q.directDbAuthenticated!==false||q.serial!==serial||q.candidate!==candidate||q.observerDigest!==sha(o)||q.observedAt!==p.observedAt||q.rosterDigest!==p.rosterDigest||q.complete!==p.count||q.group1!==p.group1||q.group2!==p.group2||q.ownerReviewRequired!==true||q.permanentMappingWritten!==false||!hex(q.aggregateDigest)||!hex(q.challenge)||q.slots?.length!==2)fail('REGISTRY');
  const t=times(p,q);if(t.some(x=>!Number.isFinite(x)||x>now)||t[1]<t[0]||t[3]<Math.max(t[1],t[2])||Math.abs(t[0]-t[2])>30000||t[3]-Math.min(t[0],t[2])>300000||requireFresh&&now-Math.min(...t)>300000)fail('FRESHNESS');
  const pair={};for(const k of ['PIN','VIS']){
   const label='QA-X904-'+k,l=p.slots.filter(s=>s.slot===label),r=q.slots.filter(s=>s.slot===label);
   if(l.length!==1||l[0].matches!==1||l[0].group2Role0Enabled!==1||r.length!==1||r[0].kind!==k||r[0].group!==2||r[0].role!==0||r[0].enabled!==true||r[0].conflicts!==0||!ref(r[0].identityRef))fail('PAIR');
   pair[k]=r[0].identityRef;
  }
  if(pair.PIN===pair.VIS)fail('PAIR_COLLISION');
  return {pair,proofDigest:sha(e),pairDigest:sha({project,candidate,serial,fps,pair,purpose:'ONE_TIME_CONNECTOR_QA_ENROLLMENT_ONLY'}),observedAt:new Date(Math.min(t[0],t[2])).toISOString(),witnessedAt:new Date(t[3]).toISOString(),roster:p.rosterDigest};
 }
 function authorize({reviewedEvidence,freshEvidence,review,manifest,expectedPr,expectedHead,allowStableReview=false},now=Date.now()){
  const a=proof(reviewedEvidence,now,!allowStableReview),b=proof(freshEvidence,now,true);
  const mode=allowStableReview?'STABLE_PAIR_FRESH_RECHECK':'EXACT_FRESH_PROOF';
  if(a.pairDigest!==b.pairDigest||(!allowStableReview&&a.proofDigest!==b.proofDigest))fail('REVIEWED_PAIR_MISMATCH');
  if(!exact(manifest,['purpose','mode','project','candidate','serial','reviewedProofDigest','pairDigest','observerRoot','registryRoot','createdAt','expiresAt','ownerDesignatedBoth','visCustody','workerMode','physicalMode'])||manifest.purpose!=='ONE_TIME_CONNECTOR_QA_ENROLLMENT_ONLY'||manifest.mode!==mode||manifest.project!==project||manifest.candidate!==candidate||manifest.serial!==serial||manifest.reviewedProofDigest!==a.proofDigest||manifest.pairDigest!==a.pairDigest||manifest.observerRoot!==fps.observer||manifest.registryRoot!==fps.registry||manifest.ownerDesignatedBoth!==true||manifest.visCustody!==true||manifest.workerMode!=='disabled'||manifest.physicalMode!=='disabled')fail('MANIFEST');
  const c=Date.parse(manifest.createdAt),x=Date.parse(manifest.expiresAt),f=Date.parse(review?.fetchedAt);
  if(!Number.isFinite(c)||!Number.isFinite(x)||c<Date.parse(a.witnessedAt)||c>now||x<=now||x>c+86400000||(!allowStableReview&&x>Date.parse(a.observedAt)+300000))fail('APPROVAL_EXPIRY');
  if(!review||review.repository!==repo||review.pr!==expectedPr||!Number.isSafeInteger(expectedPr)||expectedPr<=0||[956,960].includes(expectedPr)||review.head!==expectedHead||!/^[a-f0-9]{40}$/.test(expectedHead)||review.open!==true||review.merged!==false||review.reviewsComplete!==true||review.manifestDigest!==sha(manifest)||!Number.isFinite(f)||f>now||now-f>30000||!Array.isArray(review.reviews))fail('REVIEW_READBACK');
  const human=review.reviews.filter(r=>r.authorId===343134351&&r.authorLogin==='bizportal'&&r.authorType==='User'&&['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(r.state));
  if(human.some(r=>!Number.isSafeInteger(r.id)||!Number.isFinite(Date.parse(r.submittedAt))))fail('REVIEW_INVALID');
  human.sort((a,b)=>Date.parse(b.submittedAt)-Date.parse(a.submittedAt)||b.id-a.id);
  const r=human[0];if(!r||r.state!=='APPROVED'||r.commitId!==expectedHead||Date.parse(r.submittedAt)<c||Date.parse(r.submittedAt)>f)fail('OWNER_APPROVAL_REQUIRED');
  return Object.freeze({...b,reviewedProofDigest:a.proofDigest,approvalDigest:sha({manifest,pr:expectedPr,head:expectedHead,reviewId:r.id,ownerId:r.authorId}),reviewId:r.id,pr:expectedPr,head:expectedHead,expiresAt:new Date(Math.min(x,Date.parse(b.observedAt)+300000)).toISOString(),provenance:'DEV_CONNECTOR_ATTESTATION'});
 }
 return {proof,authorize,fps};
}
module.exports={verifier,sha,project,candidate,serial};
