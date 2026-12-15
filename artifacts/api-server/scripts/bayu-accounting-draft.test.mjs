import test from 'node:test';
import assert from 'node:assert/strict';
import {accountingDraftFixture as fixture} from './bayu-accounting-draft.fixture.mjs';
import {buildBayuAccountingDraft as plan} from './bayu-accounting-draft.mjs';
test('exact proposal mirrors each original account independently with precise cents',()=>{
 const r=plan(fixture());assert.equal(r.status,'EXACT_DRAFT_FINANCE_REVIEW_REQUIRED');assert.equal(r.executable,false);
 assert.equal(r.postingDate,null);assert.equal(r.draft.roundingDifference,'0.27');
 assert.deepEqual(r.draft.internalLines.map(x=>[x.sourceLineId,x.direction,x.amount]),[
  [3391,'credit','300000.00'],[3392,'debit','270270.27'],[3393,'debit','29729.73']]);
 assert.deepEqual(r.draft.publicLines.map(x=>[x.sourceLineId,x.debit,x.credit]),[
  [17658,'0.00','300000.00'],[17659,'270270.00','0.00'],[17660,'29730.00','0.00']]);
 assert.equal(r.draft.internalTax.tax,'-29730.00');assert.equal(r.draft.publicTax.tax,'-29730.00');
 assert.equal(r.draft.cashOutflow,false);assert.equal(r.draft.bankReceiptCreation,false);
});
test('reject different source identities, wrong amount, extra line, prior reversal, or tax reported',()=>{
 for(const f of [x=>x.internalLines[1].amount='270270.00',x=>x.publicLines[1].line_id=99,
  x=>x.publicLines.push(x.publicLines[0]),x=>x.publicTax[1].is_reported=true,
  x=>delete x.publicTax[1].reported_at,x=>x.internalTax[1].status='reversed',
  x=>x.existingPublicOffsets=1,x=>x.existingPublicTaxOffsets=1,x=>x.internalTax[1].tax_amount='29729.73']){
  const e=fixture();f(e);const r=plan(e);assert.equal(r.sourceExact,false);assert.equal(r.draft,null);assert.equal(r.executable,false);
 }
});
