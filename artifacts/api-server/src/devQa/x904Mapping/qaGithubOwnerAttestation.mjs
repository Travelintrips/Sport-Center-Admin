// DEV QA only. Trusted host MUST fetch GitHub review, commit and manifest via
// authenticated GitHub API. Caller-supplied reviews are not authority.
import {createHash,createPublicKey,verify} from 'node:crypto';
const candidate='32d9f0174e288dcf7d01d454f1b5b31e846baf7e',serial='TDBD234200545';
const repository='Travelintrips/Sport-Center-Admin',ownerId=343134351,ownerLogin='bizportal';
const fields=['scope','serial','candidate','evidenceId','observedAt','registryObservedAt','rosterDigest','registryDigest','rosterComplete','group1','group2','other','slots','ownerDesignation','visCustody'];
const slotFields=['slot','kind','identityRef','group','role','enabled','uniqueRoster','customerLinks','memberLinks','bookingLinks','grantLinks','custodyLinks','poolConflicts','pendingCommands'];
const exact=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x));
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const stable=x=>typeof x==='string'&&/^sha256:[a-f0-9]{64}$/.test(x);
const canonical=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?'['+x.map(canonical).join(',')+']':'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
const digest=x=>createHash('sha256').update(canonical(x)).digest('hex');
const fail=x=>{throw Error(x)};
export const signerMessage=(role,p)=>Buffer.from('SC-X904-QA-GITHUB-OWNER-V2\0'+role+'\0'+canonical(p));
export const evidenceDigest=e=>digest(e);
export function createQaGithubOwnerVerifier({scope,roots,approval,fetchCurrentReview,workerMode,physicalMode}){
 if(!['DEV_ATTESTATION','FIXTURE_ATTESTATION'].includes(scope)||workerMode!=='disabled'||physicalMode!=='disabled'||!exact(roots,['observer','registry'])||!exact(approval,['repository','pr','head'])||approval.repository!==repository||!Number.isSafeInteger(approval.pr)||approval.pr<=0||approval.pr===956||!sha(approval.head)||typeof fetchCurrentReview!=='function')fail('INVALID_GITHUB_OWNER_TRUST');
 const keys=Object.fromEntries(Object.entries(roots).map(([r,p])=>[r,createPublicKey(p)]));
 const rootFingerprints=Object.fromEntries(Object.entries(keys).map(([r,k])=>{if(k.asymmetricKeyType!=='ed25519')fail('ED25519_REQUIRED');return [r,createHash('sha256').update(k.export({format:'der',type:'spki'})).digest('hex')]}));
 if(rootFingerprints.observer===rootFingerprints.registry)fail('INDEPENDENT_ROOTS_REQUIRED');
 const pinned=Object.freeze({...approval});
 function verifySources(envelope,now){
  if(!exact(envelope,['payload','signatures'])||!exact(envelope.payload,fields)||!exact(envelope.signatures,['observer','registry']))fail('INVALID_ATTESTATION_SCHEMA');
  const p=envelope.payload;
  if(p.scope!==scope||p.serial!==serial||p.candidate!==candidate||!uuid(p.evidenceId))fail('WRONG_SCOPE_SERIAL_OR_HEAD');
  const times=[p.observedAt,p.registryObservedAt].map(Date.parse);
  if(times.some(t=>!Number.isFinite(t)||t>now||now-t>300000))fail('STALE_EVIDENCE');
  if(!hash(p.rosterDigest)||p.registryDigest!==p.rosterDigest||p.rosterComplete!==true||p.other!==0||![p.group1,p.group2].every(Number.isSafeInteger)||p.group1<0||p.group2<2||p.ownerDesignation!==true||p.visCustody!==true)fail('ROSTER_OR_CUSTODY_UNPROVEN');
  if(!Array.isArray(p.slots)||p.slots.length!==2)fail('PAIR_REQUIRED');
  const pair={};
  for(const s of p.slots){
   if(!exact(s,slotFields)||!['PIN','VIS'].includes(s.kind)||s.slot!=='QA-X904-'+s.kind||pair[s.kind]||!stable(s.identityRef)||s.group!==2||s.role!==0||s.enabled!==true||s.uniqueRoster!==true||!['customerLinks','memberLinks','bookingLinks','grantLinks','custodyLinks','poolConflicts','pendingCommands'].every(k=>s[k]===0))fail('EXCLUSIVITY_OR_GROUP_UNPROVEN');
   pair[s.kind]=s.identityRef;
  }
  if(!pair.PIN||!pair.VIS||pair.PIN===pair.VIS)fail('DISTINCT_PAIR_REQUIRED');
  for(const r of Object.keys(keys)){const sig=envelope.signatures[r];if(typeof sig!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(sig)||!verify(null,signerMessage(r,p),keys[r],Buffer.from(sig,'base64url')))fail('SIGNATURE_INVALID');}
  return {p,times,pair,digest:evidenceDigest(envelope)};
 }
 function verifyReview(source,state,now){
  const {p,times,digest:ed}=source;
  if(!exact(state,['repository','pr','head','open','merged','fetchedAt','reviewsComplete','manifest','reviews'])||state.repository!==repository||state.pr!==pinned.pr||state.head!==pinned.head||state.open!==true||state.merged!==false||state.reviewsComplete!==true||!Array.isArray(state.reviews))fail('OWNER_REVIEW_TARGET_MISMATCH');
  const fetched=Date.parse(state.fetchedAt);
  if(!Number.isFinite(fetched)||fetched>now||now-fetched>30000)fail('OWNER_REVIEW_READBACK_STALE');
  const m=state.manifest;
  if(!exact(m,['scope','purpose','candidate','serial','evidenceId','evidenceDigest','observerRoot','registryRoot','createdAt','expiresAt','workerMode','physicalMode'])||m.scope!==scope||m.purpose!=='ONE_TIME_QA_IDENTITY_RECORDING_ONLY'||m.candidate!==candidate||m.serial!==serial||m.evidenceId!==p.evidenceId||m.evidenceDigest!==ed||m.observerRoot!==rootFingerprints.observer||m.registryRoot!==rootFingerprints.registry||m.workerMode!=='disabled'||m.physicalMode!=='disabled')fail('OWNER_MANIFEST_MISMATCH');
  const created=Date.parse(m.createdAt),expiry=Date.parse(m.expiresAt);
  if(!Number.isFinite(created)||!Number.isFinite(expiry)||created<Math.max(...times)||created>now||expiry<=now||expiry>Math.min(...times)+300000)fail('OWNER_MANIFEST_EXPIRED');
  const rev=state.reviews.filter(r=>r?.authorId===ownerId&&r.authorLogin===ownerLogin&&r.authorType==='User'&&['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(r.state));
  if(rev.some(r=>!Number.isSafeInteger(r.id)||!Number.isFinite(Date.parse(r.submittedAt))))fail('OWNER_REVIEW_INVALID');
  rev.sort((a,b)=>Date.parse(b.submittedAt)-Date.parse(a.submittedAt)||b.id-a.id);
  const last=rev[0];
  if(!last||last.state!=='APPROVED'||last.commitId!==pinned.head||Date.parse(last.submittedAt)<created||Date.parse(last.submittedAt)>Math.min(now,fetched))fail('OWNER_APPROVAL_REQUIRED');
  return last;
 }
 return Object.freeze({rootFingerprints:Object.freeze(rootFingerprints),verifySources(envelope,now=Date.now()){const s=verifySources(envelope,now);return Object.freeze({evidenceId:s.p.evidenceId,evidenceDigest:s.digest,observedAt:new Date(Math.min(...s.times)).toISOString()})},async verifyEnvelope(envelope,now=Date.now()){
  const snapshot=structuredClone(envelope),source=verifySources(snapshot,now);
  const state=await fetchCurrentReview(Object.freeze({...pinned}));
  const evaluated=Math.max(now,Date.now());
  const fresh=verifySources(snapshot,evaluated);
  const review=verifyReview(fresh,state,evaluated);
  const attestationDigest=digest({envelope:snapshot,owner:{repository,pr:pinned.pr,head:pinned.head,reviewId:review.id,authorId:ownerId,manifest:state.manifest}});
  return Object.freeze([fresh.p.evidenceId,new Date(Math.min(...fresh.times)).toISOString(),fresh.p.rosterDigest,attestationDigest,fresh.pair.PIN,fresh.pair.VIS,scope]);
 }});
}
