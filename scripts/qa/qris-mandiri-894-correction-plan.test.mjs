import test from "node:test";
import assert from "node:assert/strict";
import { planMandiriQrisCorrection894 } from "./qris-mandiri-894-correction-plan.mjs";
const payment = (id, amount, mdrAmount, netAmount)=>({
 id, amount, mdrAmount, netAmount, companyId:1, provider:"mandiri_direct", method:"QRIS", status:"confirmed", settlementStatus:"unsettled", expectedSettlementDate:"2026-11-14", hasActiveSettlement:false, hasBankMatch:false, postedConfirmationJournal:true
});
const input=()=>({
 report:{date:"2026-11-14",accountEnding:"7220",gross:510000,discount:3150,net:506850},
 bankMutation:{id:434494,transactionDate:"2026-11-14",amount:506850,status:"unmatched",direction:"IN",companyId:1},
 settlementDate:"2026-11-14",providerMdrRate:0.007,
 payments:[payment(894,350000,2450,347550),payment(895,100000,0,100000),payment(896,30000,0,0),payment(897,30000,0,30000)]
});
test("matches actual 14 Nov report arithmetic and proposes only two source corrections, never writing",()=>{
 const r=planMandiriQrisCorrection894(input());
 assert.equal(r.currentCalculatedNet,507550);
 assert.equal(r.reportNet,506850);
 assert.equal(r.reportMdr,3150);
 assert.deepEqual(r.proposedChanges,[
  {paymentId:895,mdrRate:0.007,mdrAmount:700,netAmount:99300},
  {paymentId:896,mdrRate:0,mdrAmount:0,netAmount:30000}
 ]);
 assert.equal(r.permittedToWrite,false);
 assert.equal(r.perPaymentEvidenceVerified,false);
});
test("blocks missing or altered bank/report evidence",()=>{
 for(const mutation of [{amount:506851},{status:"posted"},{companyId:2},{transactionDate:"2026-11-15"}]){
  const x=input();Object.assign(x.bankMutation,mutation);
  assert.throws(()=>planMandiriQrisCorrection894(x));
 }
});
test("blocks settled, already-matched, wrong company or missing posted confirmation journal",()=>{
 for(const patch of [{hasActiveSettlement:true},{hasBankMatch:true},{companyId:3},{postedConfirmationJournal:false}]){
  const x=input();Object.assign(x.payments[1],patch);
  assert.throws(()=>planMandiriQrisCorrection894(x),/PAYMENT_SOURCE_NOT_CORRECTABLE/);
 }
});
test("blocks changed source amounts and fee-rate assumptions",()=>{
 for(const patch of [{mdrAmount:700},{netAmount:99300},{amount:100100}]){
  const x=input();Object.assign(x.payments[1],patch);
  assert.throws(()=>planMandiriQrisCorrection894(x));
 }
 const x=input();x.providerMdrRate=0;assert.throws(()=>planMandiriQrisCorrection894(x),/SOURCE_BASELINE_CHANGED/);
});
test("rejects drift in any of the other two payments (never reassigns Mandiri fee)",()=>{
 for (const entry of [
  {index:0,patch:{mdrAmount:2300}},
  {index:0,patch:{netAmount:347500}},
  {index:3,patch:{mdrAmount:150}},
  {index:3,patch:{amount:31000}}
 ]) {
  const x=input();
  Object.assign(x.payments[entry.index],entry.patch);
  assert.throws(()=>planMandiriQrisCorrection894(x),/SOURCE_BASELINE_CHANGED|GROSS_BANK_REPORT_MISMATCH/);
 }
});
test("cannot turn the planning proposal into financial authorization",()=>{
 const x=input();x.perPaymentEvidenceVerified=true;
 const r=planMandiriQrisCorrection894(x);
 assert.equal(r.permittedToWrite,false);
 assert.equal(r.perPaymentEvidenceVerified,true);
});
