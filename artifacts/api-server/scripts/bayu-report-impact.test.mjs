import test from 'node:test';
import assert from 'node:assert/strict';
import {buildBayuReportImpact as impact} from './bayu-report-impact.mjs';
const fixture=()=>({
  definitions:[
    {viewname:'accounting_balance_sheet_v',definition_hash:'53e541e065647ed575ddcc9402f49c3a'},
    {viewname:'accounting_profit_loss_v',definition_hash:'7cf80a6bf4b1480352112b287eb7de0b'},
    {viewname:'accounting_trial_balance_v',definition_hash:'8959fe60c3ece70b90ab99b886ae7a83'},
  ],
  lines:[33443,33462].flatMap(entry_id=>[
    {account_id:49109,debit:'0.00',credit:'29730.00'},
    {account_id:72354,debit:'0.00',credit:'270270.00'},
    {account_id:75590,debit:'300000.00',credit:'0.00'},
  ].map(r=>({...r,entry_id,status:'posted',is_reversed:false,voided:false}))),
});
test('observed report predicate can lose the valid payment even when both journals balance',()=>{
  const r=impact(fixture());
  assert.equal(r.status,'DOUBLE_OFFSET_RISK');
  assert.deepEqual(r.accounts.map(a=>[a.accountId,a.baselineNet,a.intendedNet,a.currentFilterAfterReversalNet]),[
    [49109,-59460,-29730,0],[72354,-540540,-270270,0],[75590,600000,300000,0],
  ]);
  assert.equal(r.executable,false);assert.equal(r.actualRuntimeCertified,false);
});
test('DEV report definition drift cannot certify the hypothetical PROD effect',()=>{
  const s=fixture();s.definitions[2].definition_hash='ceb5f1715c6b10032134869847b3cab6';
  const r=impact(s);assert.equal(r.status,'REPORT_DEFINITION_REVIEW_REQUIRED');
  assert.ok(r.accounts.every(a=>a.currentFilterAfterReversalNet===null));
});
test('rejects altered or duplicate lines, nonposted original or missing data',()=>{
  for(const mutate of [
    s=>s.lines[0].credit='29729.73',
    s=>s.lines.push(s.lines[0]),
    s=>s.lines[0].status='voided',
    s=>s.lines[0].is_reversed=true,
    s=>s.lines.pop(),
  ]){const s=fixture();mutate(s);assert.equal(impact(s).status,'SOURCE_DRIFT_OR_MISSING');}
});
