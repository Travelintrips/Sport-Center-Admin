import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const route=readFileSync(new URL("../artifacts/api-server/src/routes/postedSettlementCorrectionOwnerOtp.ts",import.meta.url),"utf8");
const index=readFileSync(new URL("../artifacts/api-server/src/routes/index.ts",import.meta.url),"utf8");
test("Owner OTP correction route is gated to DEV and current Owner/Super Admin session",()=>{
 assert.match(index,/router\.use\(postedSettlementCorrectionOwnerOtpRouter\)/);
 assert.match(route,/roleMiddleware\("owner", "super_admin"\)/);
 assert.match(route,/process\.env\.APP_ENV === "development"/);
 assert.match(route,/POSTED_CORRECTION_DEV_APPROVAL_ENABLED/);
 assert.match(route,/POSTED_CORRECTION_DEV_WRITE_ENABLED/);
 assert.match(route,/POSTED_CORRECTION_DATABASE_PROJECT_MISMATCH/);
 assert.doesNotMatch(route,/queryToken|_token|req\.query\._token/);
});
test("OTP is generated server-side, HMAC-hashed, purpose separated and bound to saved email",()=>{
 assert.match(route,/crypto\.randomInt\(0, 1_000_000\)/);
 assert.match(route,/crypto\.createHmac\("sha256"/);
 assert.match(route,/crypto\.timingSafeEqual/);
 assert.match(route,/posted-qris-date-compensation/);
 assert.match(route,/usersTable\.email/);
 assert.match(route,/purpose=\$2/);
 assert.match(route,/attempts<5/);
 assert.match(route,/expires_at>now\(\)/);
 assert.match(route,/code_hash=NULL/);
 assert.match(route,/signed_email_otp/);
});
test("email cannot authorize arbitrary source or cross-company ledger",()=>{
 assert.match(route,/bm\.company_id=1/);
 assert.match(route,/p\.expected_settlement_date<>b\.settlement_date::text/);
 assert.match(route,/p\.settlement_status='unsettled'/);
 assert.match(route,/bm\.status='unmatched'/);
 assert.match(route,/b\.bank_mutation_id IS NULL/);
 assert.match(route,/sourceBatchId/);
 assert.match(route,/sourcePaymentId/);
 assert.match(route,/bankMutationId/);
});
test("financial posting requires fresh purpose OTP, scoped approval and explicit DEV transaction",()=>{
 assert.match(route,/executeApprovedDevCorrection\(client/);
 assert.match(route,/approvalRequestId/);
 assert.match(route,/approved_at>now\(\)-interval '30 minutes'/);
 assert.match(route,/approval_type='signed_email_otp'/);
 assert.match(route,/POSTED_CORRECTION_DEV_WRITE_GATE_CLOSED/);
 assert.doesNotMatch(route,/UPDATE sport_center\.payment_settlement_items/);
 assert.doesNotMatch(route,/DELETE FROM sport_center\.accounting_journals/);
});
