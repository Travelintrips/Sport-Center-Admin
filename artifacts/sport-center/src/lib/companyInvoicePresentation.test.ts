import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCompanyInvoicePresentation as build } from './companyInvoicePresentation.ts';
const example = () => ({
  grandTotal: 2532800, totalAmount: 2532800, dpp: 2281802, dppNilaiLain: 2091652, ppnAmount: 250998, pphAmount: 228180, netAmount: 2304620,
  items: Array.from({length: 10}, (_,i) => ({
    id: i+1, bookingId: i+1, bookingDate: '2026-12-'+String(2+Math.floor(i/2)*7).padStart(2,'0'), startTime: i%2?'17:00':'16:00',
    orderNumber: 'QA-'+i, subtotal: i===0?732800:200000, totalAmount: i===0?732800:200000, pphAmount: i===0?66018:18018,
    additionalCharges: i===0?[{name:'Air Mineral 4 Dus',amount:532800}]:[],
  })).reverse(),
});
test('split 10 sessions, preserve per-session DPP, reconcile rounding without mutating input',()=>{
  const invoice=example(); const before=JSON.stringify(invoice);
  const result=build(invoice);
  assert.equal(result.usage.length,10); assert.equal(result.charges.length,1);
  assert.equal(result.usage[0].dpp,180180); assert.equal(result.usage[0].gross,200000);
  assert.equal(result.usageTotal.gross,2000000); assert.equal(result.chargeTotal.gross,532800);
  assert.equal(result.chargeTotal.dpp,480000); assert.equal(result.chargeTotal.ppn,52800);
  assert.equal(result.adjustment.dpp,2); assert.equal(result.adjustment.ppn,-2);
  assert.equal(result.header.net,2304620); assert.ok(result.reconciled); assert.ok(result.hasRounding);
  assert.equal(JSON.stringify(invoice),before);
  assert.deepEqual(build(invoice),result);
});
test('no tax stays zero',()=>{
  const result=build({grandTotal:100000,dpp:100000,ppnAmount:0,items:[{subtotal:100000,additionalCharges:[{name:'Add',amount:10000}]}]});
  assert.equal(result.chargeTotal.ppn,0); assert.equal(result.totals.dpp,100000); assert.ok(result.reconciled);
});
test('unverified, excessive charges and mismatched totals never silently reconcile',()=>{
  const inv=example(); inv.items[9].additionalCharges=[{name:'Invalid',amount:900000}];
  const result=build(inv); assert.equal(result.charges.length,0); assert.ok(result.warnings.length>0);
  const drift=build({...inv,grandTotal:3000000}); assert.equal(drift.reconciled,false); assert.equal(drift.hasRounding,false);
});
test('duplicates are flagged without silently deleting booked amounts',()=>{
  const inv=example(); inv.items.push({...inv.items[0]});
  assert.ok(build(inv).warnings.some(x=>x.includes('ganda')));
  assert.equal(build(inv).reconciled,false);
});

test('explicit quantity and price may be derived but unknown labels remain unknown',async()=>{
  const {describeInvoiceCharge}=await import('./companyInvoicePresentation.ts');
  assert.deepEqual(describeInvoiceCharge({name:'Air Mineral 4 Dus',amount:532800}),{name:'Air Mineral',quantity:'4 dus',unitPrice:133200});
  assert.deepEqual(describeInvoiceCharge({name:'Air Mineral',amount:532800}),{name:'Air Mineral',quantity:'—',unitPrice:null});
  assert.equal(describeInvoiceCharge({name:'Air Mineral 3 Dus',amount:10}).unitPrice,null);
});
