// Read-only release evidence, not authority to backdate a financial posting.
export const periodFields=Object.freeze(['financial_period_closed','public_locked','financial_closing_closed','sc_locked','bank_closing_candidates']);
// Owner requested that the draft follow the original posting date. This is
// a proposal only, not a signed Finance/Owner release receipt.
export const BAYU_REQUESTED_POSTING_DATE='2026-09-08';
const periods=['2026-09','2026-10','2026-11','2026-12'];
const entryFields=['id','date','company_id','branch_id','division_id','source_module'];
const hasFields=(r,keys)=>r!==null&&typeof r==='object'&&keys.every(k=>Object.hasOwn(r,k));
const copy=(r,keys)=>Object.fromEntries(keys.map(key=>[key,r?.[key]??null]));
export function canonicalBayuPeriodEvidence(evidence) {
 const array=x=>Array.isArray(x)?x:[];
 return {
  requestedPostingDate:BAYU_REQUESTED_POSTING_DATE,
  postingDatePolicy:"FOLLOW_ORIGINAL_JOURNAL_DATE_DRAFT_ONLY",
  sourceFieldsComplete:array(evidence?.sourceEntries).every(r=>hasFields(r,entryFields))&&hasFields(evidence?.scSource,['id','date','company_id','status']),
  months:array(evidence?.months).map(r=>copy(r,['period',...periodFields])).sort((a,b)=>String(a.period).localeCompare(String(b.period))),
  sourceEntries:array(evidence?.sourceEntries).map(r=>copy(r,entryFields)).sort((a,b)=>Number(a.id)-Number(b.id)),
  scSource:copy(evidence?.scSource,['id','date','company_id','status']),
 };
}
export function buildBayuPeriodImpact(evidence) {
 const e=canonicalBayuPeriodEvidence(evidence);
 const complete=e.months.length===periods.length&&e.months.every((r,i)=>r.period===periods[i]&&
  periodFields.every(k=>Number.isSafeInteger(r[k])&&r[k]>=0));
 const sourceExact=e.sourceFieldsComplete&&e.sourceEntries.length===2&&e.sourceEntries.every((r,i)=>r.id===[33443,33462][i]&&
  r.date==='2026-09-08'&&r.company_id===1&&r.branch_id===null&&r.division_id===null&&r.source_module===null)&&
  e.scSource.id===1128&&e.scSource.date==='2026-09-08'&&e.scSource.company_id===1&&e.scSource.status==='posted';
 const closed=complete?e.months.filter(r=>periodFields.some(k=>r[k]>0)).map(r=>r.period):[];
 const selectedDraftPostingDate=complete&&sourceExact&&closed.length===0?e.requestedPostingDate:null;
 const status=!complete?'PERIOD_EVIDENCE_INCOMPLETE':!sourceExact?'PERIOD_SOURCE_DRIFT':
  closed.length?'PERIOD_CLOSURE_REVIEW_REQUIRED':'NO_CLOSINGS_OBSERVED_FINANCE_REVIEW_REQUIRED';
 return {readOnly:true,status,sourceExact,complete,closedOrBankReviewPeriods:closed,
  months:e.months,sourceEntries:e.sourceEntries,scSource:e.scSource,
  requestedPostingDate:e.requestedPostingDate,selectedDraftPostingDate,
  dateSelected:selectedDraftPostingDate!==null,postingDateApprovedForExecution:false,financeApprovalRequired:true,executable:false};
}
