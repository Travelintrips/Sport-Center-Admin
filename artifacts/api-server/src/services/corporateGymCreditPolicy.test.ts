import { describe,expect,test } from "@jest/globals";
import { parseAgreement } from "./corporateGymDraftPolicy";
import { parseCreditTerms,creditBillingPreview,resolveCorporateCreditEligibility,validateCreditExposure,buildCorporateGymLedgerProposal } from "./corporateGymCreditPolicy";
const agreement=parseAgreement({companyId:1,contractNumber:"CG",startDate:"2027-01-16",endDate:"2027-02-28",seatCount:10,ratePerSeat:310000,topDays:30,billingCycle:"monthly"});
const base={today:"2027-02-10",contractStart:"2027-01-01",contractEnd:"2027-03-31",periodStart:"2027-02-01",periodEnd:"2027-02-28",dueDate:"2027-02-09",graceDays:7,approved:true,rosterCurrent:true,identityVerified:true,invoiceIssued:true,arPosted:true,invoiceVoided:false,remainingAmount:100000,settlementVerified:false};
describe("distinct corporate credit policy",()=>{
 test("daily proration exactly rounds shared quota, full period unchanged",()=>{
  expect(creditBillingPreview(agreement,parseCreditTerms({graceDays:7,proration:"daily"}),"2027-01-15","2027-01",10).subtotalBeforeTax).toBe(1600000);
  expect(creditBillingPreview(agreement,parseCreditTerms({graceDays:0,proration:"full_period"}),"2027-01-15","2027-01",10).subtotalBeforeTax).toBe(3100000);
 });
 test("requires explicit grace and proration",()=>{expect(()=>parseCreditTerms({graceDays:31,proration:"daily"})).toThrow();expect(()=>parseCreditTerms({graceDays:0})).toThrow();});
 test("approved TOP is eligible before and during grace only",()=>{
  expect(resolveCorporateCreditEligibility(base)).toBe("eligible_top");
  expect(resolveCorporateCreditEligibility({...base,today:"2027-02-16"})).toBe("eligible_top");
  expect(resolveCorporateCreditEligibility({...base,today:"2027-02-17"})).toBe("suspend");
  expect(resolveCorporateCreditEligibility({...base,graceDays:0})).toBe("suspend");
 });
 test("no activation for draft or missing AR",()=>{
  expect(resolveCorporateCreditEligibility({...base,invoiceIssued:false})).toBe("review_required");
  expect(resolveCorporateCreditEligibility({...base,arPosted:false})).toBe("review_required");
  expect(resolveCorporateCreditEligibility({...base,identityVerified:false})).toBe("review_required");
 });
 test("paid must independently verify settlement",()=>{
  expect(resolveCorporateCreditEligibility({...base,remainingAmount:0})).toBe("review_required");
  expect(resolveCorporateCreditEligibility({...base,remainingAmount:0,settlementVerified:true,today:"2027-02-25"})).toBe("eligible_paid");
 });
 test("replacement, cancellation and expiry never retain corporate entitlement",()=>{
  expect(resolveCorporateCreditEligibility({...base,rosterCurrent:false})).toBe("suspend");
  expect(resolveCorporateCreditEligibility({...base,invoiceVoided:true})).toBe("suspend");
  expect(resolveCorporateCreditEligibility({...base,today:"2027-04-01"})).toBe("suspend");
 });
 test("credit limit no under-reservation or over-exposure",()=>{
  const x={companyLimit:1200000,openInvoiceExposure:100000,pendingRequests:550000,newReservation:550000,subtotal:500000};
  expect(()=>validateCreditExposure(x)).not.toThrow();
  expect(()=>validateCreditExposure({...x,newReservation:550001})).toThrow();
  expect(()=>validateCreditExposure({...x,newReservation:499999})).toThrow();
 });
 test("AR issue balanced; no bank receipt; settlement credits AR not duplicate revenue",()=>{
   const proposal=buildCorporateGymLedgerProposal({dpp:1000000,ppn:110000,gross:1110000,customerWithheldPph:100000,reconciledBankAmount:1010000});
   expect(proposal.kind).toBe("unposted_proposal");
   for(const lines of [proposal.issue,proposal.settlement!]) expect(lines.reduce((sum,line)=>sum+line.debit-line.credit,0)).toBe(0);
   expect(proposal.issue.some(l=>l.purpose.startsWith("bank"))).toBe(false);
   expect(proposal.settlement!.some(l=>l.purpose==="gym_revenue")).toBe(false);
   expect(proposal.settlement!.find(l=>l.purpose==="corporate_receivable")!.credit).toBe(1110000);
   expect(buildCorporateGymLedgerProposal({dpp:1000000,ppn:110000,gross:1110000,customerWithheldPph:100000,reconciledBankAmount:null}).settlement).toBeNull();
   expect(()=>buildCorporateGymLedgerProposal({dpp:1000000,ppn:110000,gross:1110000,customerWithheldPph:100000,reconciledBankAmount:1000000})).toThrow();
 });
});
