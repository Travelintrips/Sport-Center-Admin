// Candidate review contract only. No decision, OTP or posting authority.
// Caller must obtain the parent snapshot and source rows server-side in a
// single authorized read-only snapshot. A digest is not an approval receipt.
import {createHash} from 'node:crypto';
import {buildBayuHistoricalFleetReversalDraft} from './bayu-fleet-reversal-draft.mjs';
const version='v10-candidate';
const purpose='sc-bayu-80-historical-projection-finance-review-candidate-v1';
const sha256=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const isDigest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const fields={entries:['id','company_id','source_id','source','status','date','entry_number','is_reversed','is_voided','voided_at','void_entry_id'],publicLines:['id','entry_id','company_id','account_id','debit','credit'],fleetLines:['id','company_id','account_id','debit','credit','source_type','source_id','source_ref','ledger_date','period','is_voided']};
const pick=(row,keys)=>{
 if(!row||typeof row!=='object'||!keys.every(k=>Object.hasOwn(row,k)))return null;
 const selected=Object.fromEntries(keys.map(k=>[k,row[k]]));
 if(Object.values(selected).some(v=>v===undefined||v!==null&&!['string','boolean','number'].includes(typeof v)))return null;
 return selected;
};
const canonical=(evidence)=>{
 if(!evidence||typeof evidence!=='object')return null;
 const output={};
 for(const [name,keys] of Object.entries(fields)){
  if(!Array.isArray(evidence[name]))return null;
  const rows=evidence[name].map(row=>pick(row,keys));if(rows.includes(null))return null;
  output[name]=rows.sort((a,b)=>String(a.id).localeCompare(String(b.id),'en'));
 }
 for(const name of ['existingPublicOffsets','existingFleetOffsets']){
  if(!Number.isSafeInteger(evidence[name])||evidence[name]<0)return null;
  output[name]=evidence[name];
 }
 return output;
};
const baseExact=base=>{
 const h=base?.financeReviewHandoff;
 return base?.caseId==='SC-BAYU-80-20261214'&&base.membershipId===80&&base.decision==='NO_GO'&&base.readOnly===true&&base.reviewFingerprintVersion==='v9'&&isDigest(base.reviewFingerprint)&&
 h?.purpose==='sc-bayu-80-historical-duplicate-finance-review-v1'&&h.status==='DRAFT_READY_FOR_FINANCE_REVIEW'&&h.snapshotVersion==='v9'&&h.snapshotDigest===base.reviewFingerprint&&h.companyId===1&&h.membershipId===80&&h.duplicateMembershipPaymentId===51&&h.duplicatePublicEntryId===33462&&h.preservePublicEntryId===33443&&h.originalSportCenterJournalId===1128&&h.publicAccountingPaymentId===11628&&h.draftPostingDate==='2026-09-08'&&h.executionAllowed===false&&h.cashOutflowAllowed===false&&h.novemberReceiptCreationAllowed===false;
};
const hold=(status)=>({purpose,version,status,decision:'NO_GO',readOnly:true,executionAllowed:false,decisionRecordingEnabled:false,ownerOtpIssuanceEnabled:false,financeDecisionVerified:false,postingDateApprovedForExecution:false,candidateDigest:null,draft:null});
export function buildBayuProjectionFinanceReviewCandidate({baseSnapshot,evidence,projectionCatalog}={}){
 if(!baseExact(baseSnapshot))return hold('PARENT_REVIEW_SNAPSHOT_HOLD');
 const observed=canonical(evidence);
 if(!observed)return hold('HISTORICAL_PROJECTION_EVIDENCE_INCOMPLETE');
 const plan=buildBayuHistoricalFleetReversalDraft(observed);
 if(!plan.draft)return hold(plan.status);
 // Bind the known catalog, not just amounts. New definitions need separate
 // review, and disabled or missing triggers must never qualify.
 const catalog=pick(projectionCatalog,['projectorHash','projectorTriggerHash','projectorEnabled','mirrorSyncHash','mirrorSyncTriggerHash','mirrorSyncEnabled']);
 if(!catalog||catalog.projectorHash!=='de12fb2b61680f63b35c96235b822d84'||catalog.projectorTriggerHash!=='53d44893599b0d88a8c1c02a8547f812'||catalog.projectorEnabled!=='O'||catalog.mirrorSyncHash!=='020899e0125cb64c75c82e2481894e7a'||catalog.mirrorSyncTriggerHash!=='bb493af8f882ecab790ef8e633cacb4f'||catalog.mirrorSyncEnabled!=='O')return hold('PROJECTION_CATALOG_REVIEW_REQUIRED');
 const payload={purpose,version,caseId:baseSnapshot.caseId,parentSnapshotVersion:'v9',parentSnapshotDigest:baseSnapshot.reviewFingerprint,companyId:1,postingDate:'2026-09-08',evidence:observed,catalog,draft:plan.draft};
 return {...hold('PROJECTION_DRAFT_READY_FOR_INDEPENDENT_REVIEW_ONLY'),parentSnapshotDigest:baseSnapshot.reviewFingerprint,candidateDigest:sha256(payload),draft:{...plan.draft,requestedPostingDate:'2026-09-08'},requiredDecisions:['DUPLICATE_NO_BANK_OUTFLOW','TAX_TREATMENT_AND_HISTORICAL_POSTING_PERIOD','AUTHORIZED_MIRROR_REVIEW_FINALIZATION','REPORT_PAIR_RECONCILIATION','DISTINCT_HISTORICAL_FLEET_PROJECTION_REVERSAL'],freshVersionedReviewRequired:true};
}
