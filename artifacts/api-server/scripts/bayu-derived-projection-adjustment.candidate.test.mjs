import test from 'node:test';
import assert from 'node:assert/strict';
import {accountingDraftFixture} from './bayu-accounting-draft.fixture.mjs';
import {deriveBayuProjectionAdjustment as derive} from './bayu-derived-projection-adjustment.candidate.mjs';
const fixture=()=>{
  const accountingEvidence=accountingDraftFixture();
  const entries=[33443,33462].map((id,i)=>({id,company_id:1,journal_id:8194,source_id:[530,540][i],
    source:'sport_center_payment',status:'posted',date:'2026-09-08',entry_number:'QA-'+id,
    previous_entry_id:null,void_entry_id:null,is_reversed:false,is_voided:false,voided_at:null,
    total_debit:'300000.00',total_credit:'300000.00'}));
  const publicLines=accountingEvidence.publicLines.map(l=>({id:l.line_id,entry_id:l.entry_id,
    company_id:null,account_id:l.account_id,debit:l.debit,credit:l.credit}));
  const fleetLines=entries.flatMap((e,i)=>publicLines.filter(l=>l.entry_id===e.id).map((l,j)=>({
    id:String(8000+i*3+j),company_id:1,source_id:e.source_id,source_type:e.source,
    source_ref:e.entry_number,account_id:l.account_id===75590?49098:l.account_id,
    debit:l.debit,credit:l.credit,ledger_date:e.date,period:'2026-09',is_voided:false})));
  const digest='a'.repeat(64),ref='QA-REVERSAL-ONLY';
  const evidence={accountingEvidence,legacyEvidence:{entries,publicLines,fleetLines,existingPublicOffsets:0,existingFleetOffsets:0},
    parentSnapshot:{caseId:'SC-BAYU-80-20261214',membershipId:80,decision:'NO_GO',readOnly:true,
      reviewFingerprintVersion:'v9',reviewFingerprint:digest,financeReviewHandoff:{
        purpose:'sc-bayu-80-historical-duplicate-finance-review-v1',status:'DRAFT_READY_FOR_FINANCE_REVIEW',
        snapshotVersion:'v9',snapshotDigest:digest,companyId:1,membershipId:80,duplicateMembershipPaymentId:51,
        duplicatePublicEntryId:33462,preservePublicEntryId:33443,originalSportCenterJournalId:1128,
        publicAccountingPaymentId:11628,draftPostingDate:'2026-09-08',
        executionAllowed:false,cashOutflowAllowed:false,novemberReceiptCreationAllowed:false}},
    projectionCatalog:{projectorHash:'de12fb2b61680f63b35c96235b822d84',projectorTriggerHash:'53d44893599b0d88a8c1c02a8547f812',
      projectorEnabled:'O',mirrorSyncHash:'020899e0125cb64c75c82e2481894e7a',
      mirrorSyncTriggerHash:'bb493af8f882ecab790ef8e633cacb4f',mirrorSyncEnabled:'O'}};
  const projected=publicLines.filter(l=>l.entry_id===33462).map((l,i)=>({
    id:String(9000+i),company_id:1,source_type:'historical_duplicate_reversal',
    source_id:33462,source_ref:ref,account_id:l.account_id,debit:l.credit,credit:l.debit,
    ledger_date:'2026-09-08',period:'2026-09',is_voided:false}));
  return {evidence,projectionReadback:{publicOffsetCount:1,fleetOffsetCount:3,existingProjectionAdjustmentCount:0,
    header:{id:33463,entry_number:ref,company_id:1,journal_id:8194,source:'historical_duplicate_reversal',
      source_id:33462,previous_entry_id:33462,date:'2026-09-08',status:'draft',entry_status:'DRAFT',
      is_reversed:false,is_voided:false,void_entry_id:null,voided_at:null,total_debit:'300000.00',total_credit:'300000.00'},
    fleetLines:projected}};
};
const inert=r=>{
  assert.equal(r.decision,'NO_GO');assert.equal(r.readOnly,true);
  for(const key of ['executionAllowed','postingAuthorized','financeDecisionVerified','ownerOtpIssuanceEnabled'])assert.equal(r[key],false);
};
test('derives two append-only projection rows, no second public receipt, all original and automatic rows unchanged',()=>{
  const x=fixture(),before=structuredClone(x),r=derive(x);
  inert(r);assert.equal(r.status,'DERIVED_PROJECTION_ADJUSTMENT_READY_FOR_REVIEW_ONLY');
  assert.match(r.adjustmentDigest,/^[0-9a-f]{64}$/);
  assert.deepEqual(r.adjustment.lines,[
    {accountId:49098,debit:'0.00',credit:'300000.00'},
    {accountId:75590,debit:'300000.00',credit:'0.00'},
  ]);
  assert.equal(r.adjustment.protectedPublicEntryId,33443);
  for(const k of ['additionalPublicJournal','additionalBankMutation','refundCreation','cashOutflow'])
    assert.equal(r.adjustment[k],false);
  assert.equal(r.adjustment.preserveAllOriginalAndProjectedRows,true);
  assert.deepEqual(x,before);
});
test('independent ledger arithmetic shows duplicate plus generic offset plus derived adjustment is zero; protected source unaffected',()=>{
  const x=fixture(),r=derive(x),duplicate=x.evidence.legacyEvidence.fleetLines.filter(l=>l.source_id===540);
  const net=new Map();
  for(const l of [...duplicate,...x.projectionReadback.fleetLines,...r.adjustment.lines]){
    const k=l.account_id??l.accountId,n=Math.round((Number(l.debit)-Number(l.credit))*100);
    net.set(k,(net.get(k)||0)+n);
  }
  assert.equal([...net.values()].every(n=>n===0),true);
  assert.equal(x.evidence.legacyEvidence.fleetLines.filter(l=>l.source_id===530).length,3);
});
test('projection row order is canonical; new projected row ID changes adjustment binding',()=>{
  const a=fixture(),b=fixture(),c=fixture();
  b.projectionReadback.fleetLines.reverse();c.projectionReadback.fleetLines[0].id='99999';
  assert.equal(derive(a).adjustmentDigest,derive(b).adjustmentDigest);
  assert.notEqual(derive(a).adjustmentDigest,derive(c).adjustmentDigest);
});
for(const [name,change] of [
  ['prior adjustment',x=>x.projectionReadback.existingProjectionAdjustmentCount=1],
  ['extra projection row',x=>x.projectionReadback.fleetOffsetCount=4],
  ['prior public offset ambiguity',x=>x.projectionReadback.publicOffsetCount=2],
  ['same original draft identity',x=>x.projectionReadback.header.id=33462],
  ['wrong draft previous entry',x=>x.projectionReadback.header.previous_entry_id=33443],
  ['already posted draft',x=>x.projectionReadback.header.status='posted'],
  ['unrelated projection source',x=>x.projectionReadback.fleetLines[0].source_id=530],
  ['foreign company',x=>x.projectionReadback.fleetLines[0].company_id=2],
  ['wrong historical date',x=>x.projectionReadback.fleetLines[0].ledger_date='2026-10-05'],
  ['reused original row',x=>x.projectionReadback.fleetLines[0].id='8000'],
  ['duplicate projection identity',x=>x.projectionReadback.fleetLines[0].id=x.projectionReadback.fleetLines[1].id],
  ['different projected account',x=>x.projectionReadback.fleetLines[0].account_id=49098],
  ['unexpected amounts',x=>x.projectionReadback.fleetLines[0].credit='299999.99'],
  ['malformed amount',x=>x.projectionReadback.fleetLines[0].debit='garbage'],
  ['voided projection',x=>x.projectionReadback.fleetLines[0].is_voided=true],
  ['projection guard disabled',x=>x.evidence.projectionCatalog.projectorEnabled='D'],
]){
  test('refuses '+name,()=>{const x=fixture();change(x);const r=derive(x);inert(r);assert.equal(r.adjustment,null);assert.equal(r.adjustmentDigest,null)});
}
test('missing input refuses without exception',()=>{for(const x of [null,undefined,{},[],1]){const r=derive(x);inert(r);assert.equal(r.adjustment,null)}});
