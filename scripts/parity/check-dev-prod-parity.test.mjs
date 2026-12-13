import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compareParity, withAuditedX904Payment, withAuditedX904Reenrollment, withAuditedProdMigrations } from "./check-dev-prod-parity.mjs";
const audited=JSON.parse(readFileSync(new URL("./audited-x904-payment-20261116.json",import.meta.url),"utf8"));
const baseline=JSON.parse(readFileSync(new URL("./prod-baseline-20261114.json",import.meta.url),"utf8"));
const fixtures=()=>({
 functions:baseline.functions.map(x=>({...x})),
 triggers:baseline.triggers.map(x=>({...x}))
});
test("the pinned PROD contract passes unchanged",()=>{
 const {functions,triggers}=fixtures();
 assert.equal(compareParity(baseline,functions,triggers).ok,true);
});
test("only exact audited PROD X904 payment migration passes; other drift still blocks",()=>{
 const {functions,triggers}=fixtures();
 const approved=withAuditedX904Payment(baseline,audited);
 const revised=functions.map(x=>x.proname===audited.function&&x.args===audited.args
   ? {...x,hash:audited.current_prod_hash}:x);
 assert.equal(compareParity(approved,revised,triggers).ok,true);
 const changed=revised.map(x=>x.proname==="sync_payment_accounting_journal"
   ? {...x,hash:"bad"}:x);
 assert.equal(compareParity(approved,changed,triggers).ok,false);
 const bad=revised.map(x=>x.proname===audited.function
   ? {...x,hash:"00000000000000000000000000000000"}:x);
 assert.equal(compareParity(approved,bad,triggers).ok,false);
 assert.throws(()=>withAuditedX904Payment(baseline,{...audited,current_prod_hash:"bad"}),/UNREVIEWED/);
 assert.throws(()=>withAuditedX904Payment({...baseline,functions:baseline.functions.map(x=>x.proname===audited.function?{...x,hash:"bad"}:x)},audited),/HISTORICAL/);
});
test("a stale journal definition blocks DEV parity",()=>{
 const {functions,triggers}=fixtures();
 functions.find(x=>x.proname==="sync_payment_accounting_journal").hash="00000000000000000000000000000000";
 const result=compareParity(baseline,functions,triggers);
 assert.equal(result.ok,false);
 assert.ok(result.changed.some(x=>x.includes("sync_payment_accounting_journal")));
});
test("a missing X904 function blocks DEV parity",()=>{
 const {functions,triggers}=fixtures();
 const result=compareParity(baseline,functions.filter(x=>x.proname!=="x904_publish_access_snapshot"),triggers);
 assert.equal(result.ok,false);
 assert.ok(result.missing.some(x=>x.includes("x904_publish_access_snapshot")));
});
test("a missing check-in trigger blocks DEV parity",()=>{
 const {functions,triggers}=fixtures();
 const result=compareParity(baseline,functions,triggers.filter(x=>x.tgname!=="gym_x904_auto_checkin_on_log"));
 assert.equal(result.ok,false);
 assert.ok(result.missing.some(x=>x.includes("gym_x904_auto_checkin_on_log")));
});
test("DEV-only helper functions do not count as PROD behavior drift",()=>{
 const {functions,triggers}=fixtures();
 functions.push({proname:"x904_dev_evidence_eligible",args:"",hash:"extra"});
 assert.equal(compareParity(baseline,functions,triggers).ok,true);
});
test("malformed or partial manifest is rejected",()=>{
 const {functions,triggers}=fixtures();
 assert.throws(()=>compareParity({...baseline,functions:baseline.functions.slice(1)},functions,triggers),/INVALID_PINNED_BASELINE/);
});

const reenrollmentAudit=JSON.parse(readFileSync(new URL("./audited-x904-reenrollment-20261209.json",import.meta.url),"utf8"));
test("exact PR 907 audited PROD release is recognized without waiving other drift",()=>{
 const expected=withAuditedProdMigrations(baseline,audited);
 const actual=structuredClone(expected);
 assert.equal(expected.functions.find(x=>x.proname==="x904_stage_new_nonmember_candidate").hash,"b138ead51dbe55b9e4de6f905f3053f4");
 assert.equal(baseline.functions.find(x=>x.proname==="x904_stage_new_nonmember_candidate").hash,"d9c28f87ae810d893b33e509a542b46f");
 assert.equal(compareParity(expected,actual.functions,actual.triggers).ok,true);
 actual.functions.find(x=>x.proname==="x904_stage_new_nonmember_candidate").hash="bad";
 assert.equal(compareParity(expected,actual.functions,actual.triggers).ok,false);
 actual.functions.find(x=>x.proname==="x904_stage_new_nonmember_candidate").hash=reenrollmentAudit.current_prod_hash;
 actual.triggers[0].hash="bad";
 assert.equal(compareParity(expected,actual.functions,actual.triggers).ok,false);
});
for(const field of Object.keys(reenrollmentAudit)){
 test("PR 907 audit rejects modified "+field,()=>{
  assert.throws(()=>withAuditedX904Reenrollment(baseline,{...reenrollmentAudit,[field]:"bad"}),/UNREVIEWED_PROD_REENROLLMENT_OVERRIDE/);
 });
}
test("PR 907 override rejects duplicate or incorrect historical identity",()=>{
 const row=baseline.functions.find(x=>x.proname===reenrollmentAudit.function&&x.args===reenrollmentAudit.args);
 assert.throws(()=>withAuditedX904Reenrollment({...baseline,functions:[...baseline.functions,row]},reenrollmentAudit),/HISTORICAL_REENROLLMENT_BASELINE_CHANGED/);
 assert.throws(()=>withAuditedX904Reenrollment({...baseline,functions:baseline.functions.map(x=>x===row?{...x,hash:"bad"}:x)},reenrollmentAudit),/HISTORICAL_REENROLLMENT_BASELINE_CHANGED/);
});
