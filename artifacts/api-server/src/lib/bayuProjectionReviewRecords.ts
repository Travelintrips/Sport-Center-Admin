import { sql, type SQL } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import type { readBayuProjectionReviewPreview } from "./bayuProjectionReviewPreview";
import { bayuProjectionReviewResponseBinding } from "./bayuProjectionReviewResponseBinding";
import { bayuProjectionDelegationContext } from "./bayuProjectionDelegationContext";

type Tx={execute(statement:SQL):PromiseLike<{rows:Record<string,unknown>[]}>};
type Candidate=Awaited<ReturnType<typeof readBayuProjectionReviewPreview>>;
type Actor={userId:number;role:string};
const REQUEST="bayu_projection_review_request_v10";
const ASSESSMENT="bayu_projection_finance_assessment_v10";
const PROPOSAL="bayu_projection_delegation_proposal_v10";
const PROPOSAL_PURPOSE="sc-bayu-80-projection-delegation-proposal-v10";
type RecordKind="request"|"assessment"|"delegation-proposal";
const CASE="SC-BAYU-80-20261214";
const isDigest=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const isId=(v:unknown):v is string=>typeof v==="string"&&/^[1-9][0-9]{0,18}$/.test(v);
// BizPortal's global user ID is opaque text; it is NOT a numeric request ID.
export const isBayuProjectionGlobalIdentity=(v:unknown):v is string=>typeof v==="string"&&v.length>=1&&v.length<=128&&v===v.trim()&&!/[\x00-\x1f\x7f]/.test(v);
const result=(status:number,code:string)=>({status,body:{code}});
const flags={executionAllowed:false,financePostingAllowed:false,ownerOtpVerified:false,ownerOtpIssuanceEnabled:false,cashOutflowAllowed:false,novemberReceiptCreationAllowed:false} as const;
const normalizedEmail=(v:unknown)=>typeof v==="string"?v.trim().toLowerCase():"";

export function validBayuProjectionRecordInput(body:unknown,kind:RecordKind):boolean {
 if(!body||typeof body!=="object"||Array.isArray(body))return false;
 const input=body as Record<string,unknown>;
 if(!isDigest(input.candidateDigest))return false;
 if(kind==="request")return Object.keys(input).length===1;
 if(kind==="delegation-proposal")return Object.keys(input).length===2&&isId(input.requestId);
 return Object.keys(input).length===5&&isId(input.requestId)&&
   typeof input.decision==="string"&&["ACCEPT_PROJECTION_DRAFT_FOR_REVIEW","REJECT_PROJECTION_DRAFT"].includes(input.decision)&&
   input.postingDate==="2026-09-08"&&typeof input.reason==="string"&&input.reason.trim().length>=12&&input.reason.trim().length<=1000;
}
function requestMetadata(c:Candidate) {
 return {purpose:"sc-bayu-80-projection-review-request-v10",requestOnly:true,version:"v10-candidate",
  candidateDigest:c.candidateDigest,parentSnapshotDigest:c.parentSnapshotDigest,caseId:CASE,companyId:1,membershipId:80,
  duplicateMembershipPaymentId:51,octoberMembershipPaymentId:75,preserveMembershipPaymentIds:[36,46,138],
  duplicatePublicEntryId:33462,preservePublicEntryId:33443,draftPostingDate:"2026-09-08",
  requiredDecisions:c.requiredDecisions,...flags};
}
const candidateReady=(c:Candidate)=>c.status==="PROJECTION_DRAFT_READY_FOR_INDEPENDENT_REVIEW_ONLY"&&c.version==="v10-candidate"&&c.decision==="NO_GO"&&c.executionAllowed===false&&c.ownerOtpIssuanceEnabled===false&&c.financeDecisionVerified===false&&isDigest(c.candidateDigest)&&isDigest(c.parentSnapshotDigest)&&c.candidateDigest!==c.parentSnapshotDigest;

// Non-posting records and an inert delegation proposal only. No role provisioning,
// no update of a pending request, no approval or issuance of an OTP. The caller
// must use the dedicated already-authorized case transaction, never a fallback.
export async function recordBayuProjectionReview(tx:Tx,actor:Actor,kind:RecordKind,body:unknown,readCurrent:()=>Promise<Candidate>) {
 if(!validBayuProjectionRecordInput(body,kind))return result(400,"BAYU_PROJECTION_RECORD_INVALID");
 if(!Number.isSafeInteger(actor.userId)||actor.userId<=0||
    (kind!=="assessment"?!["owner","admin"].includes(actor.role):actor.role!=="finance"))return result(403,"BAYU_PROJECTION_RECORD_ROLE_REQUIRED");
 const input=body as {candidateDigest:string;requestId?:string;decision?:string;postingDate?:string;reason?:string};
 await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL SERIALIZABLE READ WRITE`);
 const identities=kind!=="assessment"?await tx.execute(sql`
   SELECT s.id,s.email,p.id::text AS global_id FROM sport_center.users s JOIN public.users p ON lower(btrim(s.email))=lower(btrim(p.email))
   WHERE s.id=${actor.userId} AND s.role::text=${actor.role} AND s.role::text IN ('owner','admin')
    AND lower(coalesce(s.account_status,''))='active' AND p.role='super_admin' AND p.system_role='super_admin'
    AND p.is_active IS TRUE AND lower(coalesce(p.status,''))='active' AND p.company_id IS NULL LIMIT 2
 `):await tx.execute(sql`
   SELECT s.id,s.email FROM sport_center.users s JOIN public.users p ON lower(btrim(s.email))=lower(btrim(p.email))
   WHERE s.id=${actor.userId} AND s.role::text='finance' AND lower(coalesce(s.account_status,''))='active'
    AND p.role='finance' AND p.is_active IS TRUE AND lower(coalesce(p.status,''))='active'
    AND (p.company_id=1 OR (p.company_id IS NULL AND EXISTS(SELECT 1 FROM public.user_allowed_companies c WHERE c.user_id::text=p.id::text AND c.company_id=1))) LIMIT 2
 `);
 const email=identities.rows[0]?.email;
 if(identities.rows.length!==1||typeof email!=="string"||!normalizedEmail(email))return result(403,"BAYU_PROJECTION_RECORD_LINKED_IDENTITY_REQUIRED");
 const candidate=await readCurrent();
 if(!candidateReady(candidate)||candidate.candidateDigest!==input.candidateDigest)return result(409,"BAYU_PROJECTION_RECORD_SOURCE_CHANGED");
 const metadata=requestMetadata(candidate);
 const requests=await tx.execute(sql`
   SELECT id,status,requested_by,metadata,approved_by,approved_at,decided_by,decided_at,approver_role,approval_type,doc_number
   FROM public.approval_requests WHERE company_id=1 AND module='sport_center' AND doc_type=${REQUEST} AND doc_id=80 ORDER BY id LIMIT 2
 `);
 const prior=requests.rows[0];
 const pending=requests.rows.length===1&&prior.status==="pending"&&prior.approver_role==="finance_approver"&&prior.approval_type===REQUEST&&prior.doc_number===CASE&&
  isId(String(prior.id))&&normalizedEmail(prior.requested_by)!==""&&prior.approved_by===null&&prior.approved_at===null&&prior.decided_by===null&&prior.decided_at===null&&isDeepStrictEqual(prior.metadata,metadata);
 const response=(id:string,reused:boolean)=>({...bayuProjectionReviewResponseBinding(candidate,id),status:"pending",reused,reviewDecisionStatus:"NOT_VERIFIED",...flags});
 if(kind==="request"){
  if(requests.rows.length){
   if(pending&&normalizedEmail(prior.requested_by)===normalizedEmail(email))return {status:200,body:response(String(prior.id),true)};
   return result(409,"BAYU_PROJECTION_RECORD_REQUEST_EXISTS");
  }
  const created=await tx.execute(sql`INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approver_role,approval_type,metadata)
   VALUES(1,'sport_center',${REQUEST},80,${CASE},${email},'pending','finance_approver',${REQUEST},${JSON.stringify(metadata)}::jsonb) RETURNING id`);
  const id=String(created.rows[0]?.id??"");if(created.rows.length!==1||!isId(id))throw Error("BAYU_PROJECTION_REQUEST_PERSIST_FAILED");
  return {status:201,body:response(id,false)};
 }
 if(kind==="delegation-proposal"){
  if(!pending||String(prior.id)!==input.requestId||normalizedEmail(prior.requested_by)!==normalizedEmail(email))return result(409,"BAYU_PROJECTION_DELEGATION_PENDING_OWNER_REQUEST_REQUIRED");
  const target=normalizedEmail(process.env.BAYU_FINANCE_DELEGATE_EMAIL_DEV);
  const revision=process.env.SC_DEV_REVISION??"";
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)||! /^[a-f0-9]{40}$/.test(revision))return result(503,"BAYU_PROJECTION_DELEGATION_TARGET_CONFIG_REQUIRED");
  if(target===normalizedEmail(email))return result(403,"BAYU_PROJECTION_DELEGATION_DISTINCT_REVIEWER_REQUIRED");
  // Both fixed principals and linked, current identities must agree. The
  // caller never supplies the reviewer email or either identity ID.
  const reviewer=await tx.execute(sql`
    SELECT s.id::text AS sc_id,p.id::text AS global_id FROM bayu_case_private_dev.principals b
    JOIN sport_center.users s ON s.id::text=b.sc_id AND lower(btrim(s.email))=lower(btrim(b.email))
    JOIN public.users p ON p.id::text=b.global_id AND lower(btrim(p.email))=lower(btrim(b.email))
    WHERE b.kind='reviewer' AND lower(btrim(b.email))=${target}
      AND s.role::text='admin' AND lower(coalesce(s.account_status,''))='active'
      AND p.role='admin' AND p.system_role IS NULL AND p.company_id IS NULL AND p.is_active IS TRUE
      AND lower(coalesce(p.status,''))='active' LIMIT 2
  `);
  const ownerGlobalId=identities.rows[0]?.global_id;
  if(!isBayuProjectionGlobalIdentity(ownerGlobalId))return result(409,"BAYU_PROJECTION_DELEGATION_LINKED_PRINCIPALS_REQUIRED");
  const owner=await tx.execute(sql`SELECT kind FROM bayu_case_private_dev.principals WHERE kind='owner' AND lower(btrim(email))=${normalizedEmail(email)} AND sc_id=${String(actor.userId)} AND global_id=${ownerGlobalId} LIMIT 2`);
  const delegate=reviewer.rows[0];
  if(owner.rows.length!==1||reviewer.rows.length!==1||!isId(String(delegate?.sc_id))||!isBayuProjectionGlobalIdentity(delegate?.global_id))return result(409,"BAYU_PROJECTION_DELEGATION_LINKED_PRINCIPALS_REQUIRED");
  const assessed=await tx.execute(sql`SELECT id FROM public.approval_requests WHERE company_id=1 AND module='sport_center' AND doc_type=${ASSESSMENT} AND doc_id=80 LIMIT 1`);
  if(assessed.rows.length)return result(409,"BAYU_PROJECTION_RECORD_ASSESSMENT_EXISTS");
  const context=bayuProjectionDelegationContext({revision,requestId:input.requestId,candidateDigest:input.candidateDigest,parentSnapshotDigest:candidate.parentSnapshotDigest,ownerEmail:normalizedEmail(email),ownerSportCenterId:String(actor.userId),ownerGlobalId,delegateSportCenterId:String(delegate.sc_id),delegateGlobalId:delegate.global_id,delegateEmail:target});
  if(!context)return result(409,"BAYU_PROJECTION_DELEGATION_CONTEXT_INVALID");
  const contextDigest=context.contextDigest;
  const proposal={purpose:PROPOSAL_PURPOSE,proposalOnly:true,version:"v10-candidate",caseId:CASE,companyId:1,membershipId:80,requestId:input.requestId,candidateDigest:input.candidateDigest,parentSnapshotDigest:candidate.parentSnapshotDigest,revision,delegateSportCenterId:String(delegate.sc_id),delegateGlobalId:String(delegate.global_id),scope:"DEV_CASE_80_ONLY",permission:"PROJECTION_DRAFT_ASSESSMENT_ONLY",maxGrantSeconds:1800,contextDigest,grantActive:false,otpIssuanceAllowed:false,...flags};
  const rows=await tx.execute(sql`SELECT id,status,requested_by,metadata,approver_role,approval_type,doc_number,approved_by,approved_at,decided_by,decided_at FROM public.approval_requests WHERE company_id=1 AND module='sport_center' AND doc_type=${PROPOSAL} AND doc_id=80 ORDER BY id LIMIT 2`);
  const existing=rows.rows[0];
  const respond=(id:string,reused:boolean)=>({...bayuProjectionReviewResponseBinding(candidate,input.requestId),proposalId:id,status:"pending",reused,contextDigest,scope:proposal.scope,permission:proposal.permission,grantActive:false,otpIssuanceAllowed:false,...flags});
  if(rows.rows.length){
   if(rows.rows.length===1&&isId(String(existing.id))&&existing.status==="pending"&&normalizedEmail(existing.requested_by)===normalizedEmail(email)&&existing.approver_role==="owner"&&existing.approval_type===PROPOSAL&&existing.doc_number===CASE&&existing.approved_by===null&&existing.approved_at===null&&existing.decided_by===null&&existing.decided_at===null&&isDeepStrictEqual(existing.metadata,proposal))return {status:200,body:respond(String(existing.id),true)};
   return result(409,"BAYU_PROJECTION_DELEGATION_PROPOSAL_EXISTS");
  }
  const created=await tx.execute(sql`INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approver_role,approval_type,metadata) VALUES(1,'sport_center',${PROPOSAL},80,${CASE},${email},'pending','owner',${PROPOSAL},${JSON.stringify(proposal)}::jsonb) RETURNING id`);
  const id=String(created.rows[0]?.id??"");if(created.rows.length!==1||!isId(id))throw Error("BAYU_PROJECTION_DELEGATION_PROPOSAL_PERSIST_FAILED");
  return {status:201,body:respond(id,false)};
 }
 if(!pending||String(prior.id)!==input.requestId||normalizedEmail(prior.requested_by)===normalizedEmail(email))return result(409,"BAYU_PROJECTION_RECORD_PENDING_DISTINCT_OWNER_REQUIRED");
 const existing=await tx.execute(sql`SELECT id FROM public.approval_requests WHERE company_id=1 AND module='sport_center' AND doc_type=${ASSESSMENT} AND doc_id=80 LIMIT 1`);
 if(existing.rows.length)return result(409,"BAYU_PROJECTION_RECORD_ASSESSMENT_EXISTS");
 const assessed={purpose:"sc-bayu-80-projection-finance-assessment-v10",assessmentOnly:true,version:"v10-candidate",caseId:CASE,companyId:1,membershipId:80,
  candidateDigest:input.candidateDigest,parentSnapshotDigest:candidate.parentSnapshotDigest,requestId:input.requestId,decision:input.decision,postingDate:input.postingDate,reason:input.reason!.trim(),
  reviewScope:candidate.requiredDecisions,stillRequired:["AUTHORIZED_PROJECTION_LIFECYCLE","ACTUAL_MIRROR_FINALIZATION","REPORT_RECONCILIATION","OWNER_OTP"],...flags};
 const created=await tx.execute(sql`INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approver_role,approval_type,metadata,decided_by,decided_at)
  VALUES(1,'sport_center',${ASSESSMENT},80,${CASE},${prior.requested_by},'reviewed','finance_approver',${ASSESSMENT},${JSON.stringify(assessed)}::jsonb,${email},CURRENT_TIMESTAMP) RETURNING id`);
 const id=String(created.rows[0]?.id??"");if(created.rows.length!==1||!isId(id))throw Error("BAYU_PROJECTION_ASSESSMENT_PERSIST_FAILED");
 return {status:201,body:{...bayuProjectionReviewResponseBinding(candidate,input.requestId),assessmentId:id,status:"reviewed",reviewDecisionStatus:"PROJECTION_DRAFT_ASSESSED_ONLY",decision:input.decision,...flags}};
}
