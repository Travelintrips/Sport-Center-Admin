// Host-only, read-only isolated runtime. No DB credentials, normal router,
// device transport, worker, payment or booking writes. Trusted orchestration
// must retrieve a current, authenticated CST-DEV READ ONLY connector result.
const {verifier,project,candidate,sha}=require('./qaConnectorEnrollment.cjs');
const {randomUUID}=require('crypto');
const scope='DEV_QA_CONNECTOR_RUNTIME_READONLY';
const flows=Object.freeze({ADMIN_PIN:'PIN',LAPANGAN_PIN:'PIN',MANDIRI_PIN:'PIN',ADMIN_VIS:'VIS',LAPANGAN_VIS:'VIS',MANDIRI_VIS:'VIS'});
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const ref=x=>typeof x==='string'&&/^sha256:[a-f0-9]{64}$/.test(x);
const exact=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x));
const guard=x=>{if(!x)throw Error('RUNTIME_GATE_REJECTED')};
const markers=Object.freeze({physicalCommandsEnabled:false,physicalAcceptance:false,bookingWritesEnabled:false,workerEnabled:false,operationalPool:false});
const blocked=(code,status=409)=>({status,body:{code,...markers}});
// The permanent enrollment review is historical authority to record only.
// Fresh signed proof is required for every read-only resolve; it NEVER authorizes physical access.
function makeReadQuery(proof,enrollment){
 guard(ref(proof?.pair?.PIN)&&ref(proof?.pair?.VIS)&&proof.pair.PIN!==proof.pair.VIS&&hex(proof.pairDigest)&&hex(enrollment?.approvalDigest)&&hex(enrollment?.reviewedProofDigest)&&enrollment.pr===961&&enrollment.head==='2e3fefd7cf8c3105ffd32567df95c544f9447eb0'&&enrollment.reviewId===6457246036);
 const q=x=>"'"+x+"'"; // all inputs are validated strict hex/fixed strings above
 return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
 SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='1s';
 SELECT current_setting('transaction_read_only') AS read_only,current_setting('transaction_isolation') AS isolation,clock_timestamp() AS evaluated_at,
 (SELECT count(*) FROM sc_x904_qa.connector_enrollment) AS rows,
 (SELECT count(*) FROM sc_x904_qa.evidence) AS evidence_rows,(SELECT count(*) FROM sc_x904_qa.booking_case) AS case_rows,
 (SELECT count(*) FROM pg_auth_members a JOIN pg_roles r ON r.oid=a.roleid WHERE r.rolname LIKE 'sc_qa_x904_%' AND (a.set_option OR a.inherit_option)) AS active_memberships,
 (SELECT count(*) FROM pg_roles WHERE rolname IN ('sc_qa_x904_owner','sc_qa_x904_evidence','sc_qa_x904_writer','sc_qa_x904_auditor') AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls) AS dormant_roles,
 e.provenance,e.pair_digest,e.approval_digest,e.reviewed_proof_digest,e.review_pr,e.review_id,e.review_head,e.accepted_at,
 (e.pin_ref=${q(proof.pair.PIN)} AND e.vis_ref=${q(proof.pair.VIS)} AND e.pin_ref<>e.vis_ref AND e.pair_digest=${q(proof.pairDigest)} AND e.approval_digest=${q(enrollment.approvalDigest)} AND e.reviewed_proof_digest=${q(enrollment.reviewedProofDigest)}) AS binding_exact
 FROM sc_x904_qa.connector_enrollment e WHERE e.singleton=true;
 ROLLBACK;`;
}
function createRuntime({scope:mode,target,workerMode,physicalMode,roots,evidence,enrollment,readback,now=()=>Date.now()}){
 guard(mode===scope&&target===project&&workerMode==='disabled'&&physicalMode==='disabled');
 const v=verifier(roots), e=structuredClone(evidence), a=structuredClone(enrollment), r=structuredClone(readback);
 const consumed=new Set(), aliases={PIN:'QA_RUNTIME_ID:'+randomUUID(),VIS:'QA_RUNTIME_ID:'+randomUUID()};
 function verifyNow(){
  const n=now(),p=v.proof(e,n,true),t=Date.parse(r.evaluated_at),accepted=Date.parse(r.accepted_at);
  guard(a.pr===961&&a.reviewId===6457246036&&a.head==='2e3fefd7cf8c3105ffd32567df95c544f9447eb0'&&hex(a.approvalDigest)&&hex(a.reviewedProofDigest)&&a.pairDigest===p.pairDigest);
  guard(r.read_only==='on'&&r.isolation==='repeatable read'&&Number.isFinite(t)&&t<=n&&n-t<=30000&&t>=Date.parse(p.witnessedAt)&&Number.isFinite(accepted)&&accepted<=t&&r.rows===1&&r.evidence_rows===0&&r.case_rows===0&&r.active_memberships===0&&r.dormant_roles===4&&r.provenance==='DEV_CONNECTOR_ATTESTATION'&&r.binding_exact===true&&r.pair_digest===p.pairDigest&&r.approval_digest===a.approvalDigest&&r.reviewed_proof_digest===a.reviewedProofDigest&&r.review_pr===a.pr&&r.review_id===a.reviewId&&r.review_head===a.head);
  return p;
 }
 // fail closed at startup and at each request; no caller-provided evidence.
 verifyNow();
 return Object.freeze({
  async status(){try{verifyNow();return {status:200,body:{code:'DEV_QA_RUNTIME_READY',scope,count:2,...markers}}}catch{return blocked('FRESH_READBACK_REQUIRED')}},
  async resolve(input){
   if(!exact(input,['flow','kind','caseRef'])||!Object.hasOwn(flows,input.flow)||flows[input.flow]!==input.kind||typeof input.caseRef!=='string'||!/^QA_RUNTIME_CASE:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input.caseRef))return blocked('INVALID_QA_CASE',400);
   try{verifyNow();if(consumed.has(input.caseRef))return blocked('DUPLICATE_QA_CASE');consumed.add(input.caseRef);
    return {status:200,body:{code:'DEV_QA_RUNTIME_MAPPING_RESOLVED',scope,flow:input.flow,kind:input.kind,slot:'QA-X904-'+input.kind,caseRef:input.caseRef,identityRef:aliases[input.kind],...markers}};
   }catch{return blocked('FRESH_READBACK_REQUIRED')}
  }
 });
}
module.exports={createRuntime,makeReadQuery,scope,flows};
