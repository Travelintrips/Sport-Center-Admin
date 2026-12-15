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

// Post-draft evidence contract, not an authorization or execution API. The
// caller must acquire both snapshots and the exact new rows inside one
// isolated transaction. A successful result still explicitly forbids posting.
const normalizedMoney=v=>{
 if(typeof v!=='string'||!/^\d+(?:\.\d{1,2})?$/.test(v))return null;
 const [whole,fraction='']=v.split('.');return (BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'))).toString();
};
const rowId=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?String(v):typeof v==='string'&&/^[1-9]\d*$/.test(v)?v:null;
const exactDraftLines=(rows,expected,original,link)=>{
 if(!Array.isArray(rows)||rows.length!==expected.length||!rows.every(r=>r&&typeof r==='object'))return false;
 const ids=rows.map(r=>rowId(r.id));
 const originals=new Set(original.map(r=>rowId(r.id)));
 if(ids.includes(null)||new Set(ids).size!==ids.length||ids.some(id=>originals.has(id)))return false;
 if(!rows.every(link)||new Set(rows.map(r=>r.account_id)).size!==expected.length)return false;
 return rows.every(r=>{
  const line=expected.find(l=>l.accountId===r.account_id);
  return line&&normalizedMoney(r.debit)===normalizedMoney(line.debit)&&normalizedMoney(r.credit)===normalizedMoney(line.credit);
 });
};
export function verifyBayuProjectionDraftReadback(input){
 const result=status=>({status,decision:'NO_GO',readOnly:true,executionAllowed:false,financeDecisionVerified:false,ownerOtpIssuanceEnabled:false,postingAuthorized:false});
 if(!input||typeof input!=='object'||Array.isArray(input)||!input.before||typeof input.before!=='object'||Array.isArray(input.before))return result('DRAFT_SCOPE_OR_OFFSET_COUNT_MISMATCH');
 const {before,afterEvidence,afterCatalog,offsetHeader,publicOffsetLines,fleetOffsetLines}=input;
 const review=buildBayuProjectionFinanceReviewCandidate(before);
 if(!review.draft||!afterEvidence||afterEvidence.existingPublicOffsets!==1||afterEvidence.existingFleetOffsets!==3)return result('DRAFT_SCOPE_OR_OFFSET_COUNT_MISMATCH');
 const original=buildBayuProjectionFinanceReviewCandidate({baseSnapshot:before.baseSnapshot,evidence:{...afterEvidence,existingPublicOffsets:0,existingFleetOffsets:0},projectionCatalog:afterCatalog});
 if(original.candidateDigest!==review.candidateDigest)return result('ORIGINAL_EVIDENCE_OR_CATALOG_CHANGED');
 const h=offsetHeader;
 if(!h||!rowId(h.id)||before.evidence.entries.some(e=>rowId(e.id)===rowId(h.id)||e.entry_number===h.entry_number)||typeof h.entry_number!=='string'||!h.entry_number||h.company_id!==1||h.journal_id!==8194||h.source!=='historical_duplicate_reversal'||h.source_id!==33462||h.previous_entry_id!==33462||h.date!=='2026-09-08'||h.status!=='draft'||h.entry_status!=='DRAFT'||h.is_reversed!==false||h.is_voided!==false||h.voided_at!==null||h.void_entry_id!==null||normalizedMoney(h.total_debit)!=='30000000'||normalizedMoney(h.total_credit)!=='30000000')return result('DRAFT_HEADER_LINK_MISMATCH');
 if(!exactDraftLines(publicOffsetLines,review.draft.publicLines,before.evidence.publicLines,r=>rowId(r.entry_id)===rowId(h.id)&&r.company_id===1))return result('PUBLIC_DRAFT_READBACK_MISMATCH');
 if(!exactDraftLines(fleetOffsetLines,review.draft.historicalFleetLines,before.evidence.fleetLines,r=>r.company_id===1&&r.source_type==='historical_duplicate_reversal'&&r.source_id===33462&&r.source_ref===h.entry_number&&r.ledger_date===h.date&&r.period==='2026-09'&&r.is_voided===false))return result('FLEET_DRAFT_READBACK_MISMATCH');
 return {...result('DISTINCT_DRAFT_READBACK_MATCHED_REVIEW_ONLY'),candidateDigest:review.candidateDigest,offsetHeaderId:String(h.id),originalEvidenceUnchanged:true};
}
