// Non-posting, append-only projection correction design.
// This does not install a trigger, mutate any Fleet row, write a journal or
// authorize any financial action. Actual approval and projection lifecycle
// integration are mandatory before a derived adjustment can be persisted.
import {createHash} from 'node:crypto';
import {buildBayuCashlessLegacyCorrectionPlan} from './bayu-cashless-legacy-correction-plan.candidate.mjs';

const purpose='sc-bayu-80-derived-projection-adjustment-v1';
const hold=status=>({purpose,status,decision:'NO_GO',readOnly:true,
  executionAllowed:false,postingAuthorized:false,financeDecisionVerified:false,
  ownerOtpIssuanceEnabled:false,adjustmentDigest:null,adjustment:null});
const id=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?String(v):
  typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v)?v:null;
const cents=v=>{
  if(typeof v!=='string'||!/^\d{1,16}(?:\.\d{1,2})?$/.test(v))return null;
  const [a,b='']=v.split('.');return BigInt(a)*100n+BigInt(b.padEnd(2,'0'));
};
const money=n=>`${n/100n}.${String(n%100n).padStart(2,'0')}`;
const eqMoney=(a,b)=>cents(a)!==null&&cents(a)===cents(b);
const vector=rows=>{
  const m=new Map();
  for(const row of rows){const a=cents(row.debit),b=cents(row.credit);if(a===null||b===null)return null;
    m.set(row.accountId,(m.get(row.accountId)||0n)+a-b)}
  for(const [k,v] of m)if(v===0n)m.delete(k);
  return m;
};
const sameVector=(a,b)=>a&&b&&a.size===b.size&&[...a].every(([k,v])=>b.get(k)===v);
const total=rows=>rows.reduce((sum,r)=>sum+cents(r.debit)-cents(r.credit),0n);

export function deriveBayuProjectionAdjustment(input){
  if(!input||typeof input!=='object'||Array.isArray(input))return hold('CORRECTION_SOURCE_HOLD');
  const {evidence,projectionReadback}=input;
  const review=buildBayuCashlessLegacyCorrectionPlan(evidence);
  if(!review.plan)return hold('CORRECTION_SOURCE_HOLD');
  const p=review.plan;
  if(!projectionReadback||projectionReadback.publicOffsetCount!==1||
     projectionReadback.fleetOffsetCount!==3||projectionReadback.existingProjectionAdjustmentCount!==0)
    return hold('PROJECTION_OFFSET_OR_REPLAY_HOLD');
  const h=projectionReadback.header;
  const originalHeaders=evidence.legacyEvidence.entries;
  if(!h||!id(h.id)||originalHeaders.some(e=>id(e.id)===id(h.id)||e.entry_number===h.entry_number)||
      typeof h.entry_number!=='string'||!h.entry_number.trim()||h.company_id!==1||h.journal_id!==8194||
      h.source!=='historical_duplicate_reversal'||h.source_id!==33462||h.previous_entry_id!==33462||
      h.date!==p.requestedPostingDate||h.status!=='draft'||h.entry_status!=='DRAFT'||
      h.is_reversed!==false||h.is_voided!==false||h.void_entry_id!==null||h.voided_at!==null||
      !eqMoney(h.total_debit,'300000.00')||!eqMoney(h.total_credit,'300000.00'))
    return hold('PUBLIC_DRAFT_LINK_HOLD');
  const projected=projectionReadback.fleetLines;
  if(!Array.isArray(projected)||projected.length!==3||projected.some(l=>!l||typeof l!=='object'))
    return hold('GENERIC_PROJECTION_SHAPE_HOLD');
  const originalIds=new Set(evidence.legacyEvidence.fleetLines.map(l=>id(l.id)));
  const ids=projected.map(l=>id(l.id));
  if(ids.includes(null)||new Set(ids).size!==3||ids.some(i=>originalIds.has(i))||
      new Set(projected.map(l=>l.account_id)).size!==3||
      projected.some(l=>l.company_id!==1||l.source_type!==h.source||l.source_id!==h.source_id||
        l.source_ref!==h.entry_number||l.ledger_date!==h.date||l.period!=='2026-09'||l.is_voided!==false))
    return hold('GENERIC_PROJECTION_IDENTITY_HOLD');
  // Never accept merely balanced values: the generic projector must have
  // produced precisely the draft's public journal account/amount vector.
  if(!projected.every(l=>{
    const q=p.bizPortal.lines.find(x=>x.accountId===l.account_id);
    return q&&eqMoney(l.debit,q.debit)&&eqMoney(l.credit,q.credit);
  }))return hold('GENERIC_PROJECTION_VECTOR_HOLD');
  const observed=projected.map(l=>({id:id(l.id),accountId:l.account_id,debit:money(cents(l.debit)),
    credit:money(cents(l.credit))})).sort((a,b)=>a.accountId-b.accountId);
  const desired=vector(p.fleetProjection.lines),actual=vector(observed);
  if(!desired||!actual)return hold('GENERIC_PROJECTION_VECTOR_HOLD');
  const keys=[...new Set([...desired.keys(),...actual.keys()])].sort((a,b)=>a-b);
  const lines=keys.map(accountId=>{
    const amount=(desired.get(accountId)||0n)-(actual.get(accountId)||0n);
    return {accountId,debit:money(amount>0n?amount:0n),credit:money(amount<0n?-amount:0n)};
  }).filter(l=>l.debit!=='0.00'||l.credit!=='0.00');
  // Exact historical mismatch only. Do not allow a generic "plug" line.
  if(lines.length!==2||!lines.some(l=>l.accountId===75590&&l.debit==='300000.00'&&l.credit==='0.00')||
      !lines.some(l=>l.accountId===49098&&l.debit==='0.00'&&l.credit==='300000.00')||
      total(lines)!==0n||!sameVector(vector([...observed,...lines]),desired))
    return hold('DISTINCT_HISTORICAL_ADJUSTMENT_HOLD');
  const duplicate=evidence.legacyEvidence.entries.find(e=>e.id===33462);
  const original=evidence.legacyEvidence.fleetLines.filter(l=>l.source_ref===duplicate.entry_number)
    .map(l=>({accountId:l.account_id,debit:l.debit,credit:l.credit}));
  if(vector([...original,...observed,...lines])?.size!==0)return hold('DUPLICATE_PROJECTION_NET_HOLD');
  const adjustment={
    originalPublicEntryId:33462,protectedPublicEntryId:33443,publicDraftId:id(h.id),
    publicDraftRef:h.entry_number,projectedRowIds:observed.map(l=>l.id),lines,
    // This is a design for two derived rows tied to the same authoritative
    // correction, not a second public receipt or independent posting.
    preserveAllOriginalAndProjectedRows:true,additionalPublicJournal:false,
    additionalBankMutation:false,refundCreation:false,cashOutflow:false,
    projectionOnly:true,requiresAuthoritativeProjectionLifecycle:true,
    requiresFinanceReview:true,
  };
  const adjustmentDigest=createHash('sha256').update(JSON.stringify({
    purpose,correctionDigest:review.candidateDigest,observed,adjustment,
  })).digest('hex');
  return {...hold('DERIVED_PROJECTION_ADJUSTMENT_READY_FOR_REVIEW_ONLY'),adjustmentDigest,adjustment};
}
