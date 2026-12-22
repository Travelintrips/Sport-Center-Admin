// Host-only planning gate. No credential creation, login grant, network or database I/O.
// Supplied catalog/custody evidence must come from independently verified host controls,
// not arbitrary HTTP callers. This gate does not certify those controls by itself.
import {createHash,createPublicKey} from 'node:crypto';
import {createQaAttestationVerifier} from './qaDurableAttestation.mjs';
const roles=['observer','registry','owner'];
const rolesDb=['sc_qa_x904_owner','sc_qa_x904_evidence','sc_qa_x904_writer','sc_qa_x904_auditor'];
const project='xssrfshdrtdfupgqwfdw';
const exact=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x));
const id=/^[a-f0-9-]{36}$/;
const fail=message=>{throw new Error(message)};
const rootDigest=p=>createHash('sha256').update(createPublicKey(p).export({format:'der',type:'spki'})).digest('hex');
export function makeQaEvidenceLeasePlan({scope,roots,envelope,custody,catalog,runner,now=Date.now()}){
 if(!['DEV_ATTESTATION','FIXTURE_ATTESTATION'].includes(scope))fail('INVALID_SCOPE');
 const expected=scope==='DEV_ATTESTATION'?project:'DISPOSABLE_QA_ONLY';
 if(!exact(custody,roles))fail('INDEPENDENT_CUSTODY_REQUIRED');
 for(const k of roles) {
  const c=custody[k];
  if(!exact(c,['custodian','rootDigest','authorityVerified','privateKeyExported'])||typeof c.custodian!=='string'||!c.custodian||c.authorityVerified!==true||c.privateKeyExported!==false||c.rootDigest!==rootDigest(roots[k]))fail('INDEPENDENT_CUSTODY_REQUIRED');
 }
 if(new Set(roles.map(k=>custody[k].custodian)).size!==3)fail('INDEPENDENT_CUSTODY_REQUIRED');
 const verifier=createQaAttestationVerifier({scope,roots,workerMode:'disabled',physicalMode:'disabled'});
 const params=verifier.verifyEnvelope(envelope,now);
 const catFields=['projectRef','database','observedAt','namespace','dormantRoles','activeMemberships','recordedInserts','nonQaReadTables','nonQaWriteTables','nonQaDefinerRoutines','createSchemaAllowed','publicCreateAllowed','publicInvokerRoutineCount','publicRoutineAuditPassed'];
 if(!exact(catalog,catFields)||catalog.projectRef!==expected||catalog.database!==(scope==='DEV_ATTESTATION'?'postgres':'x904_qa_durable_fixture')||catalog.namespace!==1||!Array.isArray(catalog.dormantRoles)||catalog.dormantRoles.length!==4||!rolesDb.every(r=>catalog.dormantRoles.includes(r))||catalog.activeMemberships!==0||catalog.recordedInserts!==0||catalog.nonQaReadTables!==0||catalog.nonQaWriteTables!==0||catalog.nonQaDefinerRoutines!==0||catalog.createSchemaAllowed!==false||catalog.publicCreateAllowed!==false||!Number.isSafeInteger(catalog.publicInvokerRoutineCount)||catalog.publicInvokerRoutineCount<0||catalog.publicRoutineAuditPassed!==true)fail('CATALOG_GUARD_BLOCKED');
 const catTime=Date.parse(catalog.observedAt);
 if(!Number.isFinite(catTime)||catTime>now||now-catTime>60000)fail('CATALOG_STALE');
 if(!exact(runner,['projectRef','dedicatedOneShot','fixedStatementsOnly','credentialsInMemoryOnly','tlsTargetVerified','cleanupVerified','writerRemainsNoLogin','workerMode','physicalMode'])||runner.projectRef!==expected||!['dedicatedOneShot','fixedStatementsOnly','credentialsInMemoryOnly','tlsTargetVerified','cleanupVerified','writerRemainsNoLogin'].every(k=>runner[k]===true)||runner.workerMode!=='disabled'||runner.physicalMode!=='disabled')fail('RUNNER_GUARD_BLOCKED');
 const expires=Math.min(now+90000,Date.parse(params[1])+300000);
 if(expires-now<30000||!id.test(params[0]))fail('INSUFFICIENT_FRESHNESS_WINDOW');
 // At most 90 seconds, do not implicitly create or enable any role. The same
 // trusted runner must always revoke LOGIN/password, end only its own QA session,
 // and verify independent readback even on uncertain commit. No writer grant.
 return Object.freeze({outcome:'QA_EVIDENCE_LEASE_PLAN_ONLY',projectRef:expected,evidenceId:params[0],attestationDigest:params[3],roles:Object.freeze(['sc_qa_x904_evidence']),expiresAt:new Date(expires).toISOString(),credentialCreated:false,roleEnabled:false,writerEnabled:false,physicalCommandsEnabled:false,physicalAcceptance:false});
}
