import test from 'node:test';
import assert from 'node:assert/strict';
import {buildBayuPeriodImpact as impact,periodFields} from './bayu-period-evidence.mjs';
const periodFixture=()=>({
 months:['2026-09','2026-10','2026-11','2026-12'].map(period=>({period,financial_period_closed:0,public_locked:0,financial_closing_closed:0,sc_locked:0,bank_closing_candidates:0})),
 sourceEntries:[33443,33462].map(id=>({id,date:'2026-09-08',company_id:1,branch_id:null,division_id:null,source_module:null})),
 scSource:{id:1128,date:'2026-09-08',company_id:1,status:'posted'},
});
test('owner requested original date is selected for draft only when source and closures are exact',()=>{
 const r=impact(periodFixture());assert.equal(r.status,'NO_CLOSINGS_OBSERVED_FINANCE_REVIEW_REQUIRED');
 assert.equal(r.dateSelected,true);assert.equal(r.requestedPostingDate,'2026-09-08');assert.equal(r.selectedDraftPostingDate,'2026-09-08');assert.equal(r.postingDateApprovedForExecution,false);assert.equal(r.executable,false);assert.equal(r.financeApprovalRequired,true);
});
test('every period closure mechanism independently blocks certification',()=>{
 for(const field of periodFields){const x=periodFixture();x.months[0][field]=1;
  const r=impact(x);assert.equal(r.status,'PERIOD_CLOSURE_REVIEW_REQUIRED');assert.deepEqual(r.closedOrBankReviewPeriods,['2026-09']);assert.equal(r.selectedDraftPostingDate,null);assert.equal(r.dateSelected,false);}
});
test('missing, duplicate, negative or malformed period data fails closed',()=>{
 for(const mutate of [x=>x.months.pop(),x=>x.months.push(x.months[0]),x=>x.months[0].public_locked=-1,x=>delete x.months[0].sc_locked,x=>x.months[0].financial_period_closed='0']){
  const x=periodFixture();mutate(x);assert.equal(impact(x).status,'PERIOD_EVIDENCE_INCOMPLETE');
 }
});
test('actual date, source dimensions and internal journal company must match',()=>{
 for(const mutate of [x=>x.sourceEntries[1].date='2026-10-08',x=>x.sourceEntries[1].source_module='other',x=>x.scSource.company_id=2,x=>delete x.sourceEntries[1].source_module]){
  const x=periodFixture();mutate(x);assert.equal(impact(x).status,'PERIOD_SOURCE_DRIFT');
 }
});
