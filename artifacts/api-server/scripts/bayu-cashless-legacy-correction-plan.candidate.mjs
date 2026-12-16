// DEV source-only contract: assemble a single cashless correction draft from
// two independently checked, raw historical evidence sets. No database
// connection, transport, approval, OTP, access grant, or posting operation.
import {createHash} from 'node:crypto';
import {buildBayuAccountingDraft,canonicalBayuAccountingDraftEvidence} from './bayu-accounting-draft.mjs';
import {reviewBayuLegacyPublicLineEvidence} from './bayu-legacy-public-line-review.candidate.mjs';

const purpose='sc-bayu-80-cashless-legacy-correction-plan-v1';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const cents=v=>{
  if(typeof v!=='string'||!/^\d{1,16}(?:\.\d{1,2})?$/.test(v))return null;
  const [whole,fraction='']=v.split('.');
  return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
};
const money=n=>`${n/100n}.${String(n%100n).padStart(2,'0')}`;
const sameAmount=(a,b)=>cents(a)!==null&&cents(a)===cents(b);
const hold=status=>({purpose,status,decision:'NO_GO',readOnly:true,
  accessAuthorized:false,executionAllowed:false,postingAuthorized:false,
  ownerOtpIssuanceEnabled:false,financeDecisionVerified:false,
  candidateDigest:null,plan:null});
const parentValid=p=>{
  const h=p?.financeReviewHandoff;
  return p?.caseId==='SC-BAYU-80-20261214'&&p.membershipId===80&&p.decision==='NO_GO'&&p.readOnly===true&&
    p.reviewFingerprintVersion==='v9'&&digest(p.reviewFingerprint)&&
    h?.purpose==='sc-bayu-80-historical-duplicate-finance-review-v1'&&
    h.status==='DRAFT_READY_FOR_FINANCE_REVIEW'&&h.snapshotVersion==='v9'&&h.snapshotDigest===p.reviewFingerprint&&
    h.companyId===1&&h.membershipId===80&&h.duplicateMembershipPaymentId===51&&
    h.duplicatePublicEntryId===33462&&h.preservePublicEntryId===33443&&
    h.originalSportCenterJournalId===1128&&h.publicAccountingPaymentId===11628&&
    h.draftPostingDate==='2026-09-08'&&h.executionAllowed===false&&
    h.cashOutflowAllowed===false&&h.novemberReceiptCreationAllowed===false;
};
const expectedCatalog=Object.freeze({
  projectorHash:'de12fb2b61680f63b35c96235b822d84',
  projectorTriggerHash:'53d44893599b0d88a8c1c02a8547f812',
  projectorEnabled:'O',
  mirrorSyncHash:'020899e0125cb64c75c82e2481894e7a',
  mirrorSyncTriggerHash:'bb493af8f882ecab790ef8e633cacb4f',
  mirrorSyncEnabled:'O',
});
const balances=rows=>{
  const debit=rows.reduce((sum,r)=>sum+cents(r.debit),0n);
  const credit=rows.reduce((sum,r)=>sum+cents(r.credit),0n);
  return debit===30000000n&&credit===30000000n;
};

export function buildBayuCashlessLegacyCorrectionPlan(input){
  if(!input||typeof input!=='object'||Array.isArray(input))return hold('INPUT_HOLD');
  const {parentSnapshot,accountingEvidence,legacyEvidence,projectionCatalog}=input;
  if(!parentValid(parentSnapshot))return hold('PARENT_REVIEW_HOLD');
  if(!projectionCatalog||!Object.entries(expectedCatalog).every(([k,v])=>Object.hasOwn(projectionCatalog,k)&&projectionCatalog[k]===v))
    return hold('PROJECTION_CATALOG_HOLD');
  const accounting=buildBayuAccountingDraft(accountingEvidence);
  if(!accounting.sourceExact||!accounting.draft)return hold('ACCOUNTING_OR_TAX_EVIDENCE_HOLD');
  const legacy=reviewBayuLegacyPublicLineEvidence(legacyEvidence);
  if(legacy.status!=='LEGACY_PARENT_ASSOCIATION_VERIFIED_REVIEW_ONLY'||!digest(legacy.evidenceDigest))
    return hold('LEGACY_RAW_SOURCE_EVIDENCE_HOLD');
  // Merely matching account amounts is insufficient: all six original public
  // line identities (including the protected journal) must match both evidence
  // sets. Do not map the original NULL company to any non-NULL value.
  const original=canonicalBayuAccountingDraftEvidence(accountingEvidence);
  if(!original.publicLines.every(a=>{
    const r=legacyEvidence.publicLines.find(l=>String(l.id)===String(a.line_id));
    return r&&r.entry_id===a.entry_id&&r.company_id===null&&r.account_id===a.account_id&&
      sameAmount(r.debit,a.debit)&&sameAmount(r.credit,a.credit);
  }))return hold('PUBLIC_LINE_IDENTITY_CROSS_CHECK_HOLD');
  const d=accounting.draft;
  const duplicate=legacyEvidence.entries.find(e=>e.id===33462);
  const fleetLines=legacyEvidence.fleetLines.filter(l=>l.source_ref===duplicate.entry_number)
    .map(l=>({sourceLineId:String(l.id),accountId:l.account_id,debit:money(cents(l.credit)),credit:money(cents(l.debit))}))
    .sort((a,b)=>a.accountId-b.accountId);
  const publicLines=d.publicLines.map(l=>({...l,originalCompanyId:null})).sort((a,b)=>a.accountId-b.accountId);
  const sportLines=d.internalLines.map(l=>({sourceLineId:l.sourceLineId,accountCode:l.accountCode,
    debit:l.direction==='debit'?l.amount:'0.00',credit:l.direction==='credit'?l.amount:'0.00'}))
    .sort((a,b)=>a.accountCode.localeCompare(b.accountCode,'en'));
  if(![sportLines,publicLines,fleetLines].every(balances))return hold('UNBALANCED_COMPENSATION_HOLD');
  const plan={
    caseId:'SC-BAYU-80-20261214',companyId:1,bookingNumber:'SC-0734',
    membershipPaymentId:51,canonicalPaymentId:540,publicAccountingPaymentId:11628,
    requestedPostingDate:'2026-09-08',postingDateApproved:false,
    sportCenter:{originalJournalId:1128,lines:sportLines,tax:d.internalTax},
    bizPortal:{originalEntryId:33462,protectedEntryId:33443,sharedJournalId:8194,
      reverseWholeSharedJournal:false,lines:publicLines,tax:d.publicTax},
    fleetProjection:{originalEntryId:33462,lines:fleetLines},
    preserveMembershipPaymentIds:[46,75,138],preserveBookingNumbers:['SC-0702','SC-1300','SC-0677','SC-1854'],
    sourceOriginalCompanyValuesPreserved:true,bankMutationCreation:false,cashOutflow:false,
    refundCreation:false,novemberReceiptCreation:false,
  };
  // Digest binds complete accounting identity/tax evidence and the separate
  // raw (explicit NULL) legacy evidence; it is not a signed release receipt.
  const candidateDigest=hash({purpose,parentSnapshotDigest:parentSnapshot.reviewFingerprint,
    accountingEvidence:original,legacyEvidenceDigest:legacy.evidenceDigest,catalog:expectedCatalog,plan});
  return {...hold('CASHLESS_LEGACY_CORRECTION_PLAN_READY_FOR_FINANCE_REVIEW'),candidateDigest,plan,
    parentSnapshotDigest:parentSnapshot.reviewFingerprint,legacyEvidenceDigest:legacy.evidenceDigest,
    financeReviewRequired:true,actualProjectionFinalizationRequired:true};
}
