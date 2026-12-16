import { jest, beforeAll, beforeEach, test, expect } from "@jest/globals";
import express from "express";
import request from "supertest";
import {accountingDraftFixture} from "../../../scripts/bayu-accounting-draft.fixture.mjs";

type MockRow={ [key:string]:unknown };
let capturedSql=0;
let writes=0;
let sandbox=false;
let drift=false;
let septemberDrift=false;
const payments:MockRow[]=[
 {id:46,period_start:"2026-09-08",period_end:"2026-10-08",status:"confirmed",payment_proof_url:"proof-46",
  canonical_payment_id:530,canonical_booking_id:758,source_booking_id:758,settlement_status:"settled"},
 {id:51,period_start:"2026-10-09",period_end:"2026-11-09",status:"confirmed",payment_proof_url:"proof-51",
  canonical_payment_id:540,canonical_booking_id:791,source_booking_id:791,settlement_status:"unsettled"},
 {id:75,period_start:"2026-11-10",period_end:"2026-12-10",status:"confirmed",payment_proof_url:"proof-75",
  canonical_payment_id:731,canonical_booking_id:1347,source_booking_id:1347,settlement_status:"settled",payment_date:null,booking_date:"2026-10-05"},
 {id:36,period_start:"2026-08-03",period_end:"2026-09-03",status:"confirmed",canonical_payment_id:512,canonical_booking_id:733,source_booking_id:733,settlement_status:"settled"},
 {id:138,period_start:"2026-12-11",period_end:"2027-01-11",status:"confirmed",canonical_status:"confirmed",payment_date:"2026-12-15",canonical_payment_id:926,canonical_booking_id:1890,source_booking_id:1890,settlement_status:"unsettled"},
];
const checks={
 period_closure_evidence:['2026-09','2026-10','2026-11','2026-12'].map(period=>({period,financial_period_closed:0,public_locked:0,financial_closing_closed:0,sc_locked:0,bank_closing_candidates:0})),
 report_period_entries:[33443,33462].map(id=>({id,date:'2026-09-08',company_id:1,branch_id:null,division_id:null,source_module:null})),
 sc_journal_period:{id:1128,date:'2026-09-08',company_id:1,status:'posted'},
 public_report_lines:accountingDraftFixture().publicLines,
 sc_accounting_draft_lines:accountingDraftFixture().internalLines,
 sc_accounting_draft_tax:accountingDraftFixture().internalTax,
 public_accounting_draft_tax:accountingDraftFixture().publicTax,
 public_draft_offsets:0,public_draft_tax_offsets:0,
 public_report_definitions:[
  {viewname:"accounting_balance_sheet_v",definition_hash:"53e541e065647ed575ddcc9402f49c3a"},
  {viewname:"accounting_profit_loss_v",definition_hash:"7cf80a6bf4b1480352112b287eb7de0b"},
  {viewname:"accounting_trial_balance_v",definition_hash:"8959fe60c3ece70b90ab99b886ae7a83"},
 ],
 current_membership:{id:80,start:"2026-12-11",end:"2027-01-11",status:"active"},
 public_payment_count:1,public_accounting_payment_count:1,duplicate_public_entry_count:1,valid_public_entry_count:1,duplicate_public_line_count:3,duplicate_public_debits:"300000",duplicate_public_credits:"300000",duplicate_public_tax:"29730",duplicate_public_revenue:"270270",duplicate_public_clearing:"300000",
 public_payment_actual:{id:205515,paymentNumber:"SCPAY-SC-540",postingStatus:"posted",accountingPaymentId:11628,amount:"300000"},
 public_accounting_actual:{id:11628,status:"posted",entryId:33462,journalId:8194,amount:"300000",voidEntryId:null},
 duplicate_entry_actual:{id:33462,status:"posted",journalId:8194,sourceId:540,debit:"300000",credit:"300000",isVoided:false,isReversed:false},
 valid_entry_actual:{id:33443,status:"posted",journalId:8194,sourceId:530,debit:"300000",credit:"300000",isVoided:false,isReversed:false},
 original_journal_count:1,journal_status:"posted",journal_booking_id:791,journal_payment_id:540,
 journal_is_reversal:false,journal_gross:"300000",journal_revenue:"270270.27",journal_tax:"29729.73",
 reversal_count:0,october_bank_claim_count:1,october_bank_claim_id:688,pending_payment_count:0
};
const qris={
 id:16,amount:"300000",match_status:"unmatched",provider_reference:"630648744192",
 issuer_rrn:null,acquirer:"MANDIRI",
};
const transaction=jest.fn(async (fn:(tx:{execute:(query:unknown)=>Promise<{rows:MockRow[]}>})=>Promise<unknown>)=>{
 let step=0;
 return fn({execute:async()=>{
   capturedSql++;step++;
   if(step===1)return {rows:[]}; // SET TRANSACTION ... READ ONLY
   if(step===2)return {rows:drift?[...payments.slice(0,2),{...payments[2],period_start:"2026-10-09"},...payments.slice(3)]:septemberDrift?[{...payments[0],period_end:"2026-10-09"},...payments.slice(1)]:payments};
   if(step===3)return {rows:[checks]};
   if(step===4)return {rows:[{canonical:sandbox?null:"sport_center.qris_email_transactions",
      sandbox:sandbox?"sport_center.qris_email_transactions_dev":null}]};
   if(step===5)return {rows:[qris]};
   throw new Error("UNEXPECTED_SQL_CALL_"+step);
 }});
});
jest.unstable_mockModule("@workspace/db",()=>Object.fromEntries([
 "db","usersTable","gymMembershipsTable","membershipPaymentsTable","paymentsTable","publicMembershipsTable",
 "gymCheckinsTable","bookingsTable","bookingHistoryTable","facilitiesTable"
].map(n=>[n,n==="db"?{transaction,insert:()=>{writes++;throw Error("UNEXPECTED_WRITE")},update:()=>{writes++;throw Error("UNEXPECTED_WRITE")},delete:()=>{writes++;throw Error("UNEXPECTED_WRITE")}}:{}])));
jest.unstable_mockModule("../../lib/auth",()=>({
 adminMiddleware:(req:any,_res:any,next:any)=>{req.user={role:String(req.headers["x-test-role"]||"anonymous")};next();}
}));
jest.unstable_mockModule("../../lib/bizportalSync",()=>({syncMembershipToBizportal:jest.fn(),syncBookingToBizportal:jest.fn(),pushMembershipPaymentAsBankMutation:jest.fn()}));
jest.unstable_mockModule("../../lib/rekapPemakaian",()=>({sendRekapPemakaianToAdmin:jest.fn()}));
jest.unstable_mockModule("../../lib/notifications",()=>({notifyMembershipPaymentProofUploaded:jest.fn()}));
jest.unstable_mockModule("../../lib/gymMembershipWaReport",()=>({notifyGymMembershipWa:jest.fn()}));
jest.unstable_mockModule("../../lib/appUrl",()=>({getBaseUrl:jest.fn()}));
jest.unstable_mockModule("../../lib/orderNumber",()=>({generateBookingOrderNumber:jest.fn()}));
jest.unstable_mockModule("../../lib/supabaseStorage",()=>({downloadFromStorageUrl:jest.fn()}));
jest.unstable_mockModule("../../lib/storage",()=>({uploadFile:jest.fn(),BUCKETS:{}}));
jest.unstable_mockModule("../../services/gymMembershipEntitlement",()=>({isWithinGymGracePeriod:jest.fn(),resolveGymRenewalStart:jest.fn()}));
jest.unstable_mockModule("../../services/x904AutomationDecision",()=>({x904PaymentConfirmedEventKey:jest.fn()}));
jest.unstable_mockModule("../../lib/x904NewMemberPin",()=>({chooseThreeDigitX904Pin:jest.fn()}));
let app:ReturnType<typeof express>;
beforeAll(async ()=>{
 const {default:route}=await import("../memberships.js");
 app=express();
 app.use((req:any,_res,next)=>{req.log={error:()=>{}};next();});
 app.use(route);
});
beforeEach(()=>{capturedSql=0;writes=0;sandbox=false;drift=false;septemberDrift=false;transaction.mockClear()});
test("non-financial role is denied before SQL",async()=>{
 const r=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","admin");
 expect(r.status).toBe(403);expect(r.body.code).toBe("FINANCE_ROLE_REQUIRED");
 expect(capturedSql).toBe(0);
});
test("unknown membership ID is denied before SQL",async()=>{
 const r=await request(app).get("/memberships/81/historical-correction-preflight").set("x-test-role","owner");
 expect(r.status).toBe(404);expect(capturedSql).toBe(0);
});
test("Owner receives a read-only NO_GO with exact source and fingerprint",async()=>{
 const r=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
 expect(r.status).toBe(200);expect(r.body.readOnly).toBe(true);
 expect(r.body.decision).toBe("NO_GO");expect(r.body.reviewFingerprint).toMatch(/^[a-f0-9]{64}$/);
 expect(r.body.reviewFingerprintVersion).toBe("v9");
 expect(r.body.reportingImpact.status).toBe("DOUBLE_OFFSET_RISK");
 expect(r.body.postingPeriodImpact.status).toBe("NO_CLOSINGS_OBSERVED_FINANCE_REVIEW_REQUIRED");
 expect(r.body.postingPeriodImpact.dateSelected).toBe(true);
 expect(r.body.postingPeriodImpact.selectedDraftPostingDate).toBe("2026-09-08");
 expect(r.body.accountingDraft.postingDate).toBe("2026-09-08");
 expect(r.body.accountingDraft.postingDateApprovedForExecution).toBe(false);
 expect(r.body.accountingDraft.status).toBe("EXACT_DRAFT_FINANCE_REVIEW_REQUIRED");
 expect(r.body.accountingDraft.draft.roundingDifference).toBe("0.27");
 expect(r.body.accountingDraft.executable).toBe(false);
 expect(r.body.blockers).toContain("POSTING_PERIOD_FINANCE_REVIEW_REQUIRED");
 expect(r.body.reportingImpact.accounts).toContainEqual(expect.objectContaining({accountId:75590,intendedNet:300000,currentFilterAfterReversalNet:0}));
 expect(r.body.blockers).toContain("PUBLIC_ACCOUNTING_REPORT_DOUBLE_OFFSET_RISK");
 expect(r.body.currentMembership).toEqual(checks.current_membership);
 expect(r.body.currentMembershipMustBePreserved).toBe(true);
 expect(r.body.correctionPreview.executable).toBe(false);
 expect(r.body.correctionPreview.prodWritesAllowed).toBe(false);
 expect(r.body.correctionPreview.corrections.map((c:any)=>c.kind)).toEqual(["VOID_DUPLICATE_ENTITLEMENT","REMAP_PERIOD_ONLY"]);
 expect(r.body.correctionPreview.ownerManualBooking).toMatchObject({membershipId:80,paymentDate:"2026-11-02",periodStart:"2026-11-10",periodEnd:"2026-12-10",autoCreateAllowed:false,ready:false,receiptCreationAllowed:false});
 expect(r.body.bankReceiptCreationAllowed).toBe(false);
 expect(r.body.blockers).toContain("REVERSAL_NOT_POSTED");
 expect(r.body.blockers).toContain("PUBLIC_ENTRY_33462_REVERSAL_REQUIRED_PRESERVE_33443");
 expect(r.body.publicAccounting.doNotReverseWholeJournal).toBe(true);
 expect(r.body.blockers).toContain("OWNER_RELEASE_APPROVAL_REQUIRED");
 expect(r.body.blockers).toContain("FINANCE_HISTORICAL_DUPLICATE_REVIEW_DECISION_REQUIRED");
 expect(r.body.financeReviewHandoff).toMatchObject({
   status:"DRAFT_READY_FOR_FINANCE_REVIEW",snapshotDigest:r.body.reviewFingerprint,
   duplicateMembershipPaymentId:51,originalSportCenterJournalId:1128,
   duplicatePublicEntryId:33462,preservePublicEntryId:33443,
   draftPostingDate:"2026-09-08",cashOutflowAllowed:false,
   reviewDecisionStatus:"NOT_VERIFIED",decisionRecordingEnabled:false,
   executionAllowed:false,novemberReceiptCreationAllowed:false,
 });
 expect(r.body.financeReviewHandoff.purpose).not.toBe(r.body.financeReviewHandoff.ownerOtpPurpose);
 expect(capturedSql).toBe(5);expect(writes).toBe(0);
});
test("finance role can review but not execute",async()=>{
 const r=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","finance");
 expect(r.status).toBe(200);expect(r.body.historicalBookingEnabled).toBe(false);expect(writes).toBe(0);
});
test("DEV QRIS sandbox is not accepted as merchant bank provenance",async()=>{
 sandbox=true;
 const r=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
 expect(r.status).toBe(200);expect(r.body.merchantSource).toBe("DEV_SANDBOX");
 expect(r.body.blockers).toContain("NOVEMBER_MERCHANT_SOURCE_NOT_CANONICAL");
 expect(r.body.novemberMerchantCandidate).toBe("CHANGED_OR_UNAVAILABLE");
 expect(writes).toBe(0);
});
test("changed payment 75 blocks the correction preview",async()=>{
 drift=true;
 const r=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
 expect(r.status).toBe(200);expect(r.body.sourceState).toBe("DRIFT_REVIEW_REQUIRED");
 expect(r.body.correctionPreview).toBeNull();expect(writes).toBe(0);
 expect(r.body.financeReviewHandoff.status).toBe("SOURCE_OR_PERIOD_HOLD");
});
test("a POST cannot execute financial correction",async()=>{
 const r=await request(app).post("/memberships/80/historical-correction-preflight")
   .set("x-test-role","owner").send({approve:true,execute:true});
 expect(r.status).toBe(404);expect(capturedSql).toBe(0);expect(writes).toBe(0);
});
test("super admin receives a NO_GO preview without mutating ledger",async()=>{
 const r=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","super_admin");
 expect(r.status).toBe(200);expect(r.body.decision).toBe("NO_GO");
 expect(r.body.correctionPreviewIsExecutable).toBe(false);
 expect(r.body.bankReceiptCreationAllowed).toBe(false);expect(writes).toBe(0);
});

test("September source period drift fails closed as read-only NO_GO",async()=>{
 septemberDrift=true;
 const r=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
 expect(r.status).toBe(200);expect(r.body.sourceState).toBe("DRIFT_REVIEW_REQUIRED");
 expect(r.body.correctionPreview).toBeNull();expect(writes).toBe(0);
 expect(r.body.financeReviewHandoff.status).toBe("SOURCE_OR_PERIOD_HOLD");
});
