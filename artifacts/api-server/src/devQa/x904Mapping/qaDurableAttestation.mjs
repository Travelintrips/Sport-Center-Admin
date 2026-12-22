// Trusted host evidence admission only. No inbound HTTP, credentials, device, or DB singleton.
// Roots MUST be supplied from separately controlled configuration; data cannot choose its signer.
import {createHash, createPublicKey, verify} from 'node:crypto';
const fields=['scope','serial','candidate','evidenceId','observedAt','registryObservedAt','rosterDigest','registryDigest','rosterComplete','group1','group2','other','slots','ownerDesignation','visCustody'];
const slotFields=['slot','kind','identityRef','group','role','enabled','uniqueRoster','customerLinks','memberLinks','bookingLinks','grantLinks','custodyLinks','poolConflicts','pendingCommands'];
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const stable=x=>typeof x==='string'&&/^sha256:[a-f0-9]{64}$/.test(x);
const canonical=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?'['+x.map(canonical).join(',')+']':'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
export const message=(role,p)=>Buffer.from('SC-X904-QA-DURABLE-V1\0'+role+'\0'+canonical(p));
const candidate='32d9f0174e288dcf7d01d454f1b5b31e846baf7e';
export function createQaAttestationVerifier({scope,roots,workerMode,physicalMode}){
 if(!['FIXTURE_ATTESTATION','DEV_ATTESTATION'].includes(scope)||workerMode!=='disabled'||physicalMode!=='disabled'||!exact(roots,['observer','registry','owner']))throw Error('INVALID_TRUST_CONFIGURATION');
 const keys=Object.fromEntries(Object.entries(roots).map(([r,p])=>[r,createPublicKey(p)]));
 const fingerprints=Object.values(keys).map(k=>{if(k.asymmetricKeyType!=='ed25519')throw Error('ED25519_REQUIRED');return createHash('sha256').update(k.export({format:'der',type:'spki'})).digest('hex')});
 if(new Set(fingerprints).size!==3)throw Error('INDEPENDENT_TRUST_ROOTS_REQUIRED');
 return Object.freeze({verifyEnvelope(envelope,now=Date.now()){
  if(!exact(envelope,['payload','signatures'])||!exact(envelope.payload,fields)||!exact(envelope.signatures,['observer','registry','owner']))throw Error('INVALID_ATTESTATION_SCHEMA');
  const p=envelope.payload;
  if(p.scope!==scope||p.serial!=='TDBD234200545'||p.candidate!==candidate||!uuid(p.evidenceId))throw Error('WRONG_SCOPE_SERIAL_OR_HEAD');
  const times=[p.observedAt,p.registryObservedAt].map(Date.parse);
  if(times.some(t=>!Number.isFinite(t)||t>now||now-t>300000))throw Error('STALE_EVIDENCE');
  if(!hash(p.rosterDigest)||p.registryDigest!==p.rosterDigest||p.rosterComplete!==true||p.other!==0||![p.group1,p.group2].every(Number.isSafeInteger)||p.group1<0||p.group2<2||p.ownerDesignation!==true||p.visCustody!==true)throw Error('ROSTER_OR_CUSTODY_UNPROVEN');
  if(!Array.isArray(p.slots)||p.slots.length!==2)throw Error('PAIR_REQUIRED');
  const pair={};
  for(const s of p.slots){
   if(!exact(s,slotFields)||!['PIN','VIS'].includes(s.kind)||s.slot!=='QA-X904-'+s.kind||pair[s.kind]||!stable(s.identityRef)||s.group!==2||s.role!==0||s.enabled!==true||s.uniqueRoster!==true||!['customerLinks','memberLinks','bookingLinks','grantLinks','custodyLinks','poolConflicts','pendingCommands'].every(k=>s[k]===0))throw Error('EXCLUSIVITY_OR_GROUP_UNPROVEN');
   pair[s.kind]=s.identityRef;
  }
  if(!pair.PIN||!pair.VIS||pair.PIN===pair.VIS)throw Error('DISTINCT_PAIR_REQUIRED');
  for(const role of Object.keys(keys)){
   const sig=envelope.signatures[role];
   if(typeof sig!=='string'||! /^[A-Za-z0-9_-]{86}$/.test(sig)||!verify(null,message(role,p),keys[role],Buffer.from(sig,'base64url')))throw Error('SIGNATURE_INVALID');
  }
  const digest=createHash('sha256').update(canonical(envelope)).digest('hex');
  return Object.freeze([p.evidenceId,new Date(Math.min(...times)).toISOString(),p.rosterDigest,digest,pair.PIN,pair.VIS,scope]);
 }});
}
