import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {executeApprovedProdCorrection} from "./qa/execute-approved-prod-settlement-correction-886.mjs";
const route=readFileSync(new URL("../artifacts/api-server/src/routes/postedSettlementCorrectionProdOwnerOtp.ts",import.meta.url),"utf8");
const exe=readFileSync(new URL("./qa/execute-approved-prod-settlement-correction-886.mjs",import.meta.url),"utf8");
const app=readFileSync(new URL("../artifacts/sport-center/src/pages/admin/PostedSettlementCorrectionProd.tsx",import.meta.url),"utf8");

test("PROD writes default OFF and exact financial source scope enforced before any query",async()=>{
  const previous={app:process.env.APP_ENV,flag:process.env.POSTED_CORRECTION_PROD_WRITE_ENABLED};
  let queries=0;
  const db={query:()=>{queries++;throw Error("QUERY_SHOULD_NOT_RUN")}};
  try {
    process.env.APP_ENV="development";
    process.env.POSTED_CORRECTION_PROD_WRITE_ENABLED="true";
    await assert.rejects(()=>executeApprovedProdCorrection(db,{approvalRequestId:1,sourceBatchId:5738,sourcePaymentId:856,bankMutationId:434462}),/POSTED_CORRECTION_PROD_WRITE_GATE_CLOSED/);
    process.env.APP_ENV="production";
    delete process.env.POSTED_CORRECTION_PROD_WRITE_ENABLED;
    await assert.rejects(()=>executeApprovedProdCorrection(db,{approvalRequestId:1,sourceBatchId:5738,sourcePaymentId:856,bankMutationId:434462}),/POSTED_CORRECTION_PROD_WRITE_GATE_CLOSED/);
    process.env.POSTED_CORRECTION_PROD_WRITE_ENABLED="true";
    for(const bad of [{sourceBatchId:5739,sourcePaymentId:856,bankMutationId:434462},{sourceBatchId:5738,sourcePaymentId:857,bankMutationId:434462},{sourceBatchId:5738,sourcePaymentId:856,bankMutationId:434463}]) {
      await assert.rejects(()=>executeApprovedProdCorrection(db,{approvalRequestId:1,...bad}),/POSTED_CORRECTION_PROD_EXACT_SCOPE_REQUIRED/);
    }
    assert.equal(queries,0);
  } finally {
    for(const [key,val] of [["APP_ENV",previous.app],["POSTED_CORRECTION_PROD_WRITE_ENABLED",previous.flag]]) {
      if(val===undefined)delete process.env[key];else process.env[key]=val;
    }
  }
});

test("separate OTP purpose, signed Owner identity, and exact pinned production database",()=>{
  assert.match(route,/process.env.APP_ENV === "production"/);
  assert.match(route,/process.env.POSTED_CORRECTION_PROD_APPROVAL_ENABLED === "true"/);
  assert.match(route,/process.env.POSTED_CORRECTION_PROD_WRITE_ENABLED !== "true"/);
  assert.match(route,/const REF = "nzdweipzckfszczzqtuw"/);
  assert.match(route,/process.env.SUPABASE_DATABASE_URL/);
  assert.match(route,/parsed.hostname === "db."/);
  assert.match(route,/parsed.hostname.endsWith/);
  assert.match(route,/parsed.pathname !== "\/postgres"/);
  assert.doesNotMatch(route,/SUPABASE_DATABASE_URL_DEV/);
  assert.match(route,/sourceBatchId !== 5738 \|\| sourcePaymentId !== 856 \|\| bankMutationId !== 434462/);
  assert.match(route,/roleMiddleware\("owner", "super_admin"\)/);
  assert.match(route,/usersTable.accountStatus/);
  assert.match(route,/user\?\.accountStatus/);
  assert.match(route,/POSTED_CORRECTION_PROD_APPROVAL_DISABLED/);
  assert.match(route,/PROD_DATABASE_CONNECT/);
  assert.match(route,/SOURCE_PREFLIGHT/);
  assert.match(route,/OTP_LEDGER_INSERT/);
  assert.match(route,/OTP_EMAIL_SEND/);
  assert.match(route,/invalidatedUndeliveredOtp/);
  assert.match(route,/code_hash=NULL,expires_at=now\(\)/);
  assert.match(route,/RETURNING id/);
  assert.match(route,/smtpResponseCode/);
  assert.match(route,/posted_settlement_correction_prod_otp_stage_failed/);
  assert.match(route,/pgCode/);
  assert.match(route,/committed/);
  assert.match(route,/posted_settlement_correction_prod_source_not_ready/);
  assert.match(route,/BATCH_NOT_VISIBLE/);
  assert.match(route,/ACTIVE_ITEM_NOT_VISIBLE/);
  assert.match(route,/PAYMENT_STATUS_OR_COMPANY/);
  assert.match(route,/MUTATION_NOT_VISIBLE/);
  assert.match(route,/MUTATION_STATUS_NOT_UNMATCHED/);
  assert.match(route,/MUTATION_COMPANY_NOT_CST/);
  assert.match(route,/MUTATION_DATE_MISMATCH/);
  assert.match(route,/databaseRole: String\(d\.database_role/);
  assert.match(route,/ownerEmail\(req\)/);
  assert.match(route,/otpHash\(email, target.purpose, code\)/);
  assert.match(route,/timingSafeEqual/);
  assert.match(route,/signed_email_otp/);
  assert.match(route,/posted-qris-date-compensation-prod/);
  assert.match(exe,/posted-qris-date-compensation-prod/);
  assert.doesNotMatch(exe,/POSTED_CORRECTION_DEV_WRITE_ENABLED/);
});

test("legacy posted source remains immutable, no bank MATCH, and OTP user action required",()=>{
  assert.match(exe,/posted_settlement_correction_ledger/);
  assert.match(exe,/FOR UPDATE OF b,j,psi,p,bm/);
  assert.match(exe,/POSTED_CORRECTION_OWNER_APPROVAL_REQUIRED/);
  assert.match(exe,/await db.query\("ROLLBACK"\)/);
  assert.doesNotMatch(exe,/UPDATE public\.bank_mutations|DELETE FROM sport_center\.accounting_journals|UPDATE sport_center\.payment_settlement_items/);
  assert.match(app,/stage\?: string/);
  assert.match(app,/result\.stage/);
  assert.match(app,/diagnosticCode\?: string/);
  assert.match(app,/diagnosticResponseCode\?: number/);
  assert.match(app,/result\.diagnosticCode/);
  assert.match(app,/result\.diagnosticResponseCode/);
  assert.match(app,/diagnosticCode/);
  assert.match(app,/details\.join\(" \/ "\)/);
  assert.match(app,/Kirim OTP Owner/);
  assert.match(app,/Verifikasi OTP/);
  assert.match(app,/Eksekusi koreksi PROD/);
  assert.match(app,/!confirm/);
  assert.match(app,/isProdHost/);
  assert.match(app,/disabled=\{true\}/);
});
