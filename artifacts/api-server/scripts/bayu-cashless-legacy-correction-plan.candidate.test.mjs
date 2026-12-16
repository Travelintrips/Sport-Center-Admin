import test from 'node:test';
import assert from 'node:assert/strict';
import {accountingDraftFixture} from './bayu-accounting-draft.fixture.mjs';
import {buildBayuCashlessLegacyCorrectionPlan as build} from './bayu-cashless-legacy-correction-plan.candidate.mjs';
import {reviewBayuLegacyPublicLineEvidence as legacyReview} from './bayu-legacy-public-line-review.candidate.mjs';

const fixture=()=>{
  const accountingEvidence=accountingDraftFixture();
  const entries=[33443,33462].map((id,i)=>({id,company_id:1,journal_id:8194,
    source_id:[530,540][i],source:'sport_center_payment',status:'posted',date:'2026-09-08',
    entry_number:'QA-'+id,previous_entry_id:null,void_entry_id:null,is_reversed:false,
    is_voided:false,voided_at:null,total_debit:'300000.00',total_credit:'300000.00'}));
  const publicLines=accountingEvidence.publicLines.map(l=>({id:l.line_id,entry_id:l.entry_id,
    company_id:null,account_id:l.account_id,debit:l.debit,credit:l.credit}));
  const fleetLines=entries.flatMap((e,i)=>publicLines.filter(l=>l.entry_id===e.id)
    .map((l,j)=>({id:String(8000+i*3+j),company_id:1,source_id:e.source_id,
      source_type:e.source,source_ref:e.entry_number,account_id:l.account_id===75590?49098:l.account_id,
      debit:l.debit,credit:l.credit,ledger_date:e.date,period:'2026-09',is_voided:false})));
  const parentDigest='a'.repeat(64);
  return {
    accountingEvidence,legacyEvidence:{entries,publicLines,fleetLines,existingPublicOffsets:0,existingFleetOffsets:0},
    parentSnapshot:{caseId:'SC-BAYU-80-20261214',membershipId:80,decision:'NO_GO',readOnly:true,
      reviewFingerprintVersion:'v9',reviewFingerprint:parentDigest,
      financeReviewHandoff:{purpose:'sc-bayu-80-historical-duplicate-finance-review-v1',
        status:'DRAFT_READY_FOR_FINANCE_REVIEW',snapshotVersion:'v9',snapshotDigest:parentDigest,
        companyId:1,membershipId:80,duplicateMembershipPaymentId:51,duplicatePublicEntryId:33462,
        preservePublicEntryId:33443,originalSportCenterJournalId:1128,publicAccountingPaymentId:11628,
        draftPostingDate:'2026-09-08',executionAllowed:false,cashOutflowAllowed:false,novemberReceiptCreationAllowed:false}},
    projectionCatalog:{projectorHash:'de12fb2b61680f63b35c96235b822d84',projectorTriggerHash:'53d44893599b0d88a8c1c02a8547f812',
      projectorEnabled:'O',mirrorSyncHash:'020899e0125cb64c75c82e2481894e7a',
      mirrorSyncTriggerHash:'bb493af8f882ecab790ef8e633cacb4f',mirrorSyncEnabled:'O'},
  };
};
const inert=r=>{
  assert.equal(r.decision,'NO_GO');
  assert.equal(r.readOnly,true);
  for(const key of ['accessAuthorized','executionAllowed','postingAuthorized','ownerOtpIssuanceEnabled','financeDecisionVerified'])
    assert.equal(r[key],false);
};
test('combines exact three-ledger cashless compensation; original raw NULL lines remain unchanged',()=>{
  const x=fixture(),copy=structuredClone(x),r=build(x);
  inert(r);assert.equal(r.status,'CASHLESS_LEGACY_CORRECTION_PLAN_READY_FOR_FINANCE_REVIEW');
  assert.match(r.candidateDigest,/^[a-f0-9]{64}$/);
  const p=r.plan;
  assert.equal(p.bookingNumber,'SC-0734');assert.equal(p.canonicalPaymentId,540);
  assert.equal(p.membershipPaymentId,51);assert.equal(p.publicAccountingPaymentId,11628);
  assert.equal(p.sportCenter.lines.find(l=>l.credit==='300000.00').accountCode,'1-1024-CST');
  assert.equal(p.bizPortal.lines.find(l=>l.credit==='300000.00').accountId,75590);
  assert.equal(p.fleetProjection.lines.find(l=>l.credit==='300000.00').accountId,49098);
  assert.equal(p.sportCenter.lines.find(l=>l.accountCode==='2-1020-CST').debit,'29729.73');
  assert.equal(p.bizPortal.lines.find(l=>l.accountId===49109).debit,'29730.00');
  assert.equal(p.bizPortal.protectedEntryId,33443);assert.equal(p.bizPortal.reverseWholeSharedJournal,false);
  assert.ok(p.bizPortal.lines.every(l=>l.originalCompanyId===null));
  for(const k of ['bankMutationCreation','cashOutflow','refundCreation','novemberReceiptCreation','postingDateApproved'])
    assert.equal(p[k],false);
  assert.deepEqual(x,copy);
});
test('legacy rows that match amounts but not accounting source identity refuse even when association alone accepts',()=>{
  const x=fixture();x.legacyEvidence.publicLines[0].id=999999;
  assert.equal(legacyReview(x.legacyEvidence).status,'LEGACY_PARENT_ASSOCIATION_VERIFIED_REVIEW_ONLY');
  const r=build(x);inert(r);assert.equal(r.status,'PUBLIC_LINE_IDENTITY_CROSS_CHECK_HOLD');
  assert.equal(r.plan,null);
});
test('row order does not change plan or digest',()=>{
  const a=fixture(),b=fixture();
  for(const k of ['entries','publicLines','fleetLines'])b.legacyEvidence[k].reverse();
  for(const k of ['internalLines','publicLines','internalTax','publicTax'])b.accountingEvidence[k].reverse();
  assert.deepEqual(build(a),build(b));
});
test('new raw Fleet row identity and parent digest each bind a different plan digest',()=>{
  const a=fixture(),b=fixture(),c=fixture();
  b.legacyEvidence.fleetLines[0].id='999999';
  c.parentSnapshot.reviewFingerprint=c.parentSnapshot.financeReviewHandoff.snapshotDigest='b'.repeat(64);
  assert.notEqual(build(a).candidateDigest,build(b).candidateDigest);
  assert.notEqual(build(a).candidateDigest,build(c).candidateDigest);
});
for(const [name,change] of [
  ['reported tax',x=>x.accountingEvidence.publicTax[1].is_reported=true],
  ['existing tax offset',x=>x.accountingEvidence.existingPublicTaxOffsets=1],
  ['existing public offset',x=>x.legacyEvidence.existingPublicOffsets=1],
  ['existing Fleet offset',x=>x.legacyEvidence.existingFleetOffsets=1],
  ['changed accounting source amount',x=>x.accountingEvidence.internalLines[2].amount='29730.00'],
  ['changed legacy source amount',x=>x.legacyEvidence.publicLines[3].debit='300001'],
  ['mixed NULL and company IDs',x=>x.legacyEvidence.publicLines[0].company_id=1],
  ['orphan public line',x=>x.legacyEvidence.publicLines[0].entry_id=999999],
  ['foreign company',x=>x.legacyEvidence.entries[0].company_id=2],
  ['wrong Fleet clearing',x=>x.legacyEvidence.fleetLines[3].account_id=75590],
  ['disabled projector',x=>x.projectionCatalog.projectorEnabled='D'],
  ['modified mirror',x=>x.projectionCatalog.mirrorSyncHash='0'.repeat(32)],
  ['different period',x=>x.parentSnapshot.financeReviewHandoff.draftPostingDate='2026-12-16'],
  ['parent authorizes execution',x=>x.parentSnapshot.financeReviewHandoff.executionAllowed=true],
  ['parent authorizes cash',x=>x.parentSnapshot.financeReviewHandoff.cashOutflowAllowed=true],
  ['wrong binding',x=>x.parentSnapshot.financeReviewHandoff.snapshotDigest='b'.repeat(64)],
]){
  test('refuses '+name,()=>{const x=fixture();change(x);const r=build(x);inert(r);assert.equal(r.candidateDigest,null);assert.equal(r.plan,null)});
}
test('missing evidence and non-object input stay inert',()=>{
  for(const bad of [null,{},[],undefined,0]){const r=build(bad);inert(r);assert.equal(r.plan,null)}
});
