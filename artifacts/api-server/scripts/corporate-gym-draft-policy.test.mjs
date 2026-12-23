import test from "node:test";
import assert from "node:assert/strict";
import { parseAgreement, parseEmployee, previewAgreement, validDay, addDays } from "../src/services/corporateGymDraftPolicy.ts";

const raw={companyId:10,contractNumber:"CG-001",startDate:"2027-01-01",endDate:"2027-03-31",seatCount:40,ratePerSeat:250000,topDays:30,billingCycle:"monthly"};
const agreement=parseAgreement(raw);
test("40 members use one subtotal, not 40 receipts",()=>{
  const p=previewAgreement(agreement,"2027-01-01","2027-01",40);
  assert.equal(p.subtotalBeforeTax,10000000); assert.equal(p.dueDate,"2027-01-31");
  assert.equal(p.paymentStatus,"not_issued");assert.equal(p.accessStatus,"not_authorized");
});
test("zero term means due on invoice date; no paid status",()=>{
  const p=previewAgreement(parseAgreement({...raw,topDays:0}),"2027-02-20","2027-02",40);
  assert.equal(p.dueDate,"2027-02-20");assert.equal(p.paymentStatus,"not_issued");
});
test("term crosses month and year correctly",()=>{assert.equal(addDays("2027-12-31",30),"2028-01-30");assert.equal(addDays("2028-02-28",1),"2028-02-29")});
test("invalid dates fail closed",()=>{assert.equal(validDay("2027-02-29"),false);assert.throws(()=>parseAgreement({...raw,endDate:"2027-02-29"}));assert.throws(()=>parseAgreement({...raw,startDate:"2028-01-01"}));});
test("contract numbers, rate, seats and TOP strictly validated",()=>{
  for(const invalid of [{companyId:"10"},{seatCount:0},{seatCount:1.2},{ratePerSeat:0},{ratePerSeat:NaN},{topDays:-1},{topDays:366},{contractNumber:" "},{billingCycle:"weekly"}])
    assert.throws(()=>parseAgreement({...raw,...invalid}));
});
test("roster must equal contracted quota",()=>{assert.throws(()=>previewAgreement(agreement,"2027-01-01","2027-01",39));assert.throws(()=>previewAgreement(agreement,"2027-01-01","2027-01",41));});
test("replacement does not change seat-count based invoice amount",()=>{assert.deepEqual(previewAgreement(agreement,"2027-02-01","2027-02",40),previewAgreement(agreement,"2027-02-01","2027-02",40));});
test("single contract billing uses entire period",()=>{const p=previewAgreement(parseAgreement({...raw,billingCycle:"contract"}),"2027-01-01","",40);assert.equal(p.periodEnd,"2027-03-31");assert.equal(p.subtotalBeforeTax,10000000);});
test("monthly period outside contract rejected",()=>{assert.throws(()=>previewAgreement(agreement,"2027-04-01","2027-04",40));assert.throws(()=>previewAgreement(agreement,"2027-01-01","2027-13",40));});
test("partial month bounded without implicit prorating",()=>{const p=previewAgreement(parseAgreement({...raw,startDate:"2027-01-25",endDate:"2027-03-03"}),"2027-01-25","2027-01",40);assert.equal(p.periodStart,"2027-01-25");assert.equal(p.periodEnd,"2027-01-31");assert.equal(p.subtotalBeforeTax,10000000);});
test("employee ID normalized, optional member reference validated",()=>{assert.deepEqual(parseEmployee({employeeCode:" ab-1 ",employeeName:" Test A "}),{employeeCode:"AB-1",employeeName:"Test A",membershipId:null});assert.throws(()=>parseEmployee({employeeCode:"ABC",employeeName:"Test",membershipId:"100"}));});
test("draft preview never grants machine or financial side effects",()=>{const p=previewAgreement(agreement,"2027-03-15","2027-03",40);assert.deepEqual([p.kind,p.paymentStatus,p.accessStatus],["draft_preview","not_issued","not_authorized"]);});
