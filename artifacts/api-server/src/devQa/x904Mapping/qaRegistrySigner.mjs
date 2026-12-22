// Trusted registry host adapter. No credentials, worker, device or operational writes.
// The host supplies a TLS-pinned *existing* registry connection and private HMAC
// seed, never a caller-supplied aggregate. Query is parameterized, read-only, scoped.
import {createHash,createPublicKey,verify,sign,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {signerMessage} from './qaGithubOwnerAttestation.mjs';
const query=readFileSync(new URL('./qaRegistryAggregateBound.sql',import.meta.url),'utf8');
const canon=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?'['+x.map(canon).join(',')+']':'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canon(x[k])).join(',')+'}';
const serial='TDBD234200545',candidate='32d9f0174e288dcf7d01d454f1b5b31e846baf7e';
const expectedSource='44bf88136fabffd6d8ff480afb33cf1efef1dde933d7a35c03182cdf8d7cb16b';
const fail=x=>{throw Error(x)};
const fresh=(s,now)=>Number.isFinite(Date.parse(s))&&Date.parse(s)<=now&&now-Date.parse(s)<=300000;
const zeros=['grant_history','member_mapping','pool_conflicts','custody_history','membership_name','pending_commands','customer_accounts','booking_name_history','duplicate_uid_or_label'];
const num=x=>typeof x==='number'?x:typeof x==='string'&&/^\d+$/.test(x)?Number(x):NaN;
export function createRegistrySigner({scope,observerKey,registryPrivateKey,hmacKey,openRegistrySession,registryTarget,workerMode,physicalMode}){
 if(!['DEV_ATTESTATION','FIXTURE_ATTESTATION'].includes(scope)||workerMode!=='disabled'||physicalMode!=='disabled'||!Buffer.isBuffer(hmacKey)||hmacKey.length!==32||typeof openRegistrySession!=='function'||registryTarget!==(scope==='DEV_ATTESTATION'?'nzdweipzckfszczzqtuw':'DISPOSABLE_QA_ONLY'))fail('INVALID_REGISTRY_SIGNER_CONFIG');
 const observer=createPublicKey(observerKey),registry=createPublicKey(registryPrivateKey);
 const fp=k=>createHash('sha256').update(k.export({format:'der',type:'spki'})).digest('hex');
 if(observer.asymmetricKeyType!=='ed25519'||registry.asymmetricKeyType!=='ed25519'||fp(observer)===fp(registry))fail('INDEPENDENT_ROOTS_REQUIRED');
 const key=Buffer.from(hmacKey);
 return Object.freeze({async prepare(observerEnvelope,now=Date.now()){
  const o=structuredClone(observerEnvelope),p=o?.payload;
  if(!p||p.scope!==(scope==='DEV_ATTESTATION'?'DEV_QA_OBSERVER_ROSTER_ONLY':'FIXTURE_QA_OBSERVER_ROSTER_ONLY')||p.serialGuard!==serial||p.sourceScriptSha256!==expectedSource||o.fingerprint!==fp(observer)||!fresh(p.observedAt,now)||p.deviceReadsInitiated!==0||p.deviceCommands!==0||!Number.isSafeInteger(p.count)||p.count!==p.complete||p.count!==p.unique||p.other!==0||p.group1+p.group2!==p.count||!Array.isArray(p.slots)||p.slots.length!==2||!['QA-X904-PIN','QA-X904-VIS'].every(l=>p.slots.filter(x=>x.slot===l&&x.matches===1&&x.group2Role0Enabled===1).length===1)||!verify(null,Buffer.from('SC-X904-QA-OBSERVER-SNAPSHOT-V1\0'+canon(p)),observer,Buffer.from(o.signature,'base64url')))fail('OBSERVER_PROOF_INVALID');
  let session,started=false;
  try{
   session=await openRegistrySession({projectRef:registryTarget,readOnly:true});
   if(!session||session.projectRef!==registryTarget||session.tlsTargetVerified!==true||(scope==='DEV_ATTESTATION'&&session.existingReadOnlyCredentialVerified!==true)||typeof session.query!=='function'||typeof session.release!=='function')fail('REGISTRY_CONNECTION_NOT_VERIFIED');
   await session.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');started=true;
   await session.query("SET LOCAL statement_timeout='8s'");await session.query("SET LOCAL lock_timeout='1s'");await session.query('SET LOCAL row_security=off');
   const r=await session.query(query,[key]);
   const a=r?.rows?.length===1?r.rows[0]:null;
   const evalNow=Math.max(now,Date.now()),observedAt=a?.observed_at instanceof Date?a.observed_at.toISOString():a?.observed_at;
   if(!a||a.read_only!=='on'||a.isolation!=='repeatable read'||a.rls_guard!=='off'||!fresh(observedAt,evalNow)||!fresh(p.observedAt,evalNow)||a.roster_digest!==p.rosterDigest||num(a.user_count)!==p.count||num(a.complete_count)!==p.count||num(a.unique_count)!==p.count||num(a.incomplete_count)!==0||num(a.g1)!==p.group1||num(a.g2)!==p.group2||!Array.isArray(a.qa_slots)||a.qa_slots.length!==2)fail('REGISTRY_CORRELATION_FAILED');
   const seen=new Set(),slots=[];
   for(const s of a.qa_slots){
    const kind=s.slot==='QA-X904-PIN'?'PIN':s.slot==='QA-X904-VIS'?'VIS':null;
    if(!kind||seen.has(kind)||typeof s.identity_ref!=='string'||!/^sha256:[a-f0-9]{64}$/.test(s.identity_ref)||s.group2_role0_enabled!==true||!['lan_matches','registry_exact','registry_total','snapshot_matches'].every(k=>num(s[k])===1)||!zeros.every(k=>num(s[k])===0))fail('REGISTRY_EXCLUSIVITY_FAILED');
    seen.add(kind);slots.push({slot:s.slot,kind,identityRef:s.identity_ref,group:2,role:0,enabled:true,uniqueRoster:true,customerLinks:0,memberLinks:0,bookingLinks:0,grantLinks:0,custodyLinks:0,poolConflicts:0,pendingCommands:0});
   }
   if(seen.size!==2||slots[0].identityRef===slots[1].identityRef)fail('IDENTITY_PAIR_INVALID');
   await session.query('ROLLBACK');started=false;
   const payload={scope,serial,candidate,evidenceId:randomUUID(),observedAt:p.observedAt,registryObservedAt:observedAt,rosterDigest:p.rosterDigest,registryDigest:a.roster_digest,rosterComplete:true,group1:p.group1,group2:p.group2,other:0,slots,ownerDesignation:true,visCustody:true};
   // Owner flags are proposed assertions, not accepted until exact GitHub review.
   return Object.freeze({payload,registrySignature:sign(null,signerMessage('registry',payload),registryPrivateKey).toString('base64url'),registryFingerprint:fp(registry),observerFinalSignatureRequired:true,ownerReviewRequired:true});
  }catch(e){if(started)try{await session.query('ROLLBACK')}catch{};if(e instanceof Error&&['REGISTRY_CONNECTION_NOT_VERIFIED','REGISTRY_CORRELATION_FAILED','REGISTRY_EXCLUSIVITY_FAILED','IDENTITY_PAIR_INVALID'].includes(e.message))throw e;fail('REGISTRY_SOURCE_REJECTED')}
  finally{if(session&&typeof session.release==='function')try{await session.release()}catch{}}
 }});
}
