// Narrow host-only bridge. No HTTP, worker, device, connection string or credentials.
// A trusted host supplies an already-provisioned, dedicated role connection.
// The pinned target capability is a host assertion, not cryptographic DB identity.
import {createQaAttestationVerifier} from './qaDurableAttestation.mjs';
const project='xssrfshdrtdfupgqwfdw';
const roles=Object.freeze({evidence:'sc_qa_x904_evidence',writer:'sc_qa_x904_writer',auditor:'sc_qa_x904_auditor'});
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const flows=new Set(['ADMIN_PIN','LAPANGAN_PIN','MANDIRI_PIN','ADMIN_VIS','LAPANGAN_VIS','MANDIRI_VIS']);
const exact=(o,ks)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===ks.length&&ks.every(k=>Object.hasOwn(o,k));
const invalid=(x)=>{throw new Error(x)};
const one=r=>r&&Array.isArray(r.rows)&&r.rows.length===1?r.rows[0]:invalid('UNEXPECTED_DB_RESPONSE');
const immutable=Object.freeze;
const markers=immutable({physicalCommandsEnabled:false,physicalAcceptance:false,operationalBookingWrites:false});
const targetFor=scope=>scope==='FIXTURE_ATTESTATION'?{projectRef:'DISPOSABLE_QA_ONLY',database:'x904_qa_durable_fixture'}:{projectRef:project,database:'postgres'};
const sql=immutable({
 identity:"SELECT current_database() AS db, session_user::text AS session_role, current_user::text AS effective_role, clock_timestamp() AS db_now, current_setting('transaction_read_only') AS read_only",
 publish:"SELECT sc_x904_qa.publish_evidence($1::uuid,$2::timestamptz,$3::text,$4::text,$5::text,$6::text,$7::text) AS result",
 admit:"SELECT sc_x904_qa.admit_case($1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::text) AS result",
 close:"SELECT sc_x904_qa.close_case($1::uuid) AS result",
 status:"SELECT sc_x904_qa.aggregate_status() AS result"
});
export function createQaDurableBridge({scope,roots,workerMode,physicalMode,target,openRoleSession}){
 const expected=targetFor(scope);
 if(!['FIXTURE_ATTESTATION','DEV_ATTESTATION'].includes(scope)||!exact(target,['projectRef','database'])||target.projectRef!==expected.projectRef||target.database!==expected.database||typeof openRoleSession!=='function')invalid('QA_TARGET_NOT_PINNED');
 const verifier=createQaAttestationVerifier({scope,roots,workerMode,physicalMode});
 // All three callers must be independent role-specific sessions; never SET ROLE or service_role.
 async function transact(role,readOnly,body){
  let session,started=false,committing=false,committed=false;
  try{
   session=await openRoleSession(immutable({role,projectRef:expected.projectRef,database:expected.database}));
   if(!session||session.projectRef!==expected.projectRef||session.database!==expected.database||session.role!==role||typeof session.query!=='function'||typeof session.release!=='function')invalid('QA_CONNECTION_PIN_MISMATCH');
   await session.query(readOnly?'BEGIN READ ONLY':'BEGIN'); started=true;
   await session.query("SET LOCAL lock_timeout='2s'");
   await session.query("SET LOCAL statement_timeout='10s'");
   const r=one(await session.query(sql.identity));
   const dbNow=new Date(r.db_now).getTime();
   if(r.db!==expected.database||r.session_role!==role||r.effective_role!==role||r.read_only!==(readOnly?'on':'off')||!Number.isFinite(dbNow)||Math.abs(Date.now()-dbNow)>30000)invalid('QA_SESSION_IDENTITY_OR_CLOCK_MISMATCH');
   const output=await body(session,dbNow);
   committing=true;
   await session.query('COMMIT'); committed=true;
   return immutable({...output,...markers});
  }catch(err){
   if(started&&!committed){try{await session.query('ROLLBACK')}catch{}}
   // A commit may have reached the server; never retry automatically or expose SQL/account details.
   if(committing&&!committed)invalid('QA_COMMIT_OUTCOME_UNKNOWN_READBACK_REQUIRED');
   if(err instanceof Error&&/^QA_(CONNECTION_PIN_MISMATCH|SESSION_IDENTITY_OR_CLOCK_MISMATCH|RESULT_MISMATCH)$/.test(err.message))throw err;
   invalid('QA_OPERATION_REJECTED');
  }finally{if(session&&typeof session.release==='function'){try{await session.release()}catch{}}}
 }
 return immutable({
  async publish(envelope){
   // Reject malformed, expired or unauthenticated evidence before opening any DB session.
   verifier.verifyEnvelope(envelope);
   // Snapshot the signed envelope to avoid a caller mutating it during asynchronous work.
   const snapshot=structuredClone(envelope);
   return transact(roles.evidence,false,async(c,now)=>{
    const params=verifier.verifyEnvelope(snapshot,now);
    const r=one(await c.query(sql.publish,params)).result;
    if(r!==params[0])invalid('QA_RESULT_MISMATCH');
    return {outcome:'QA_EVIDENCE_RECORDED',evidenceId:r};
   });
  },
  async admit(input){
   if(!exact(input,['caseId','evidenceId','flow','kind','bookingRef','paymentRef','grantRef'])||typeof input.caseId!=='string'||typeof input.evidenceId!=='string'||!uuid.test(input.caseId)||!uuid.test(input.evidenceId)||!flows.has(input.flow)||!['PIN','VIS'].includes(input.kind)||!input.flow.endsWith('_'+input.kind)||!['bookingRef','paymentRef','grantRef'].every((k,i)=>typeof input[k]==='string'&&input[k].startsWith(['QA_BOOKING:','QA_PAYMENT:','QA_GRANT:'][i])&&uuid.test(input[k].slice(['QA_BOOKING:','QA_PAYMENT:','QA_GRANT:'][i].length))))invalid('INVALID_QA_CASE');
   const p=[input.caseId,input.evidenceId,input.flow,input.kind,input.bookingRef,input.paymentRef,input.grantRef];
   return transact(roles.writer,false,async(c)=>{
    const r=one(await c.query(sql.admit,p)).result;
    if(r!==p[0])invalid('QA_RESULT_MISMATCH');
    return {outcome:'QA_CASE_RECORDED',caseId:r};
   });
  },
  async closeMarker(caseId){
   if(typeof caseId!=='string'||!uuid.test(caseId))invalid('INVALID_QA_CASE');
   return transact(roles.writer,false,async(c)=>{
    const r=one(await c.query(sql.close,[caseId])).result;
    if(typeof r!=='boolean')invalid('QA_RESULT_MISMATCH');
    return {outcome:r?'QA_CASE_MARKER_CLOSED':'QA_CASE_MARKER_UNCHANGED',caseId};
   });
  },
  async status(){
   return transact(roles.auditor,true,async(c)=>{
    const r=one(await c.query(sql.status)).result;
    if(!exact(r,['evidenceCount','caseCount','openCount',...Object.keys(markers)])||!['evidenceCount','caseCount','openCount'].every(k=>Number.isSafeInteger(r[k])&&r[k]>=0)||r.openCount>r.caseCount||Object.keys(markers).some(k=>r[k]!==false))invalid('QA_RESULT_MISMATCH');
    return {outcome:'QA_AGGREGATE_ONLY',evidenceCount:r.evidenceCount,caseCount:r.caseCount,openCount:r.openCount};
   });
  }
 });
}
