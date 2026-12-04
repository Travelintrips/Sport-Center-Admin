import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const route=readFileSync(new URL("../artifacts/api-server/src/routes/qrisMdrCorrection894Dev.ts",import.meta.url),"utf8");
const index=readFileSync(new URL("../artifacts/api-server/src/routes/index.ts",import.meta.url),"utf8");
const executor=readFileSync(new URL("./qa/execute-approved-dev-mandiri-894-correction.mjs",import.meta.url),"utf8");
test("new financial-correction HTTP endpoints are default-off DEV-only and Owner scoped",()=>{
 assert.match(index,/router\.use\(qrisMdrCorrection894DevRouter\)/);
 assert.match(route,/roleMiddleware\("owner", "super_admin"\)/);
 assert.match(route,/process\.env\.APP_ENV === "development"/);
 assert.match(route,/QRIS894_DEV_APPROVAL_ENABLED/);
 assert.match(route,/QRIS894_DEV_WRITE_ENABLED/);
 assert.match(route,/QRIS894_DEV_DATABASE_REF_MISMATCH/);
 assert.doesNotMatch(route,/req\.query\._token|queryToken/);
});
test("Owner readiness is SELECT-only and blocks absent DEV source or untrusted report",()=>{
 assert.match(route,/router\.get\("\/admin\/qris-mdr-corrections\/dev\/readiness"/);
 assert.match(route,/BANK_MUTATION_NOT_IN_DEV/);
 assert.match(route,/PAYMENT_COHORT_NOT_IN_DEV/);
 assert.match(route,/TRUSTED_REPORT_NOT_CONFIGURED/);
 assert.match(route,/CORRECTION_ALREADY_RECORDED/);
 assert.match(route,/readyForExecution:false/);
 assert.match(route,/financialPostingPerformed:false/);
 assert.doesNotMatch(route.slice(route.indexOf('// Read-only preflight'),route.indexOf('router.post("/admin/qris-mdr-corrections/dev/otp/request"')),/INSERT INTO|UPDATE |DELETE FROM/i);
});
test("separate Owner pool stays CST-DEV pinned and compatible with live Supavisor TLS",()=>{
 assert.match(route,/const DEV_REF = "xssrfshdrtdfupgqwfdw"/);
 assert.match(route,/!url.hostname.includes\(DEV_REF\)/);
 assert.match(route,/!decodeURIComponent\(url.username\).includes\(DEV_REF\)/);
 assert.match(route,/process.env.QRIS894_FINANCE_DATABASE_URL_DEV/);
 assert.match(route,/login.split\("\."\)\[0\] !== "sc_qris894_dev_finance"/);
 assert.doesNotMatch(route,/const raw = process.env.SUPABASE_DATABASE_URL_DEV/);
 assert.match(executor,/String\(cp.user \?\? ""\).split\("\."\)\[0\] === "sc_qris894_dev_finance"/);
 assert.match(route,/sport_center.qris894_owner_otp/);
 assert.match(executor,/sport_center.qris894_owner_otp/);
 assert.match(route,/ssl: \{rejectUnauthorized: false\}/);
 assert.match(route,/process.env.APP_ENV === "development"/);
 assert.match(route,/max: 2/);
});
test("OTP is new, purpose-bound and never accepts caller-supplied amounts or report SHA",()=>{
 assert.match(route,/qris-mdr-source-correction:1:434494:2026-11-14/);
 assert.match(route,/String\(process\.env\.QRIS894_REPORT_SHA256_DEV/);
 assert.match(route,/Object\.keys\(req\.body \?\? \{\}\)\.length!==0/);
 assert.match(route,/crypto\.randomInt\(0,1000000\)/);
 assert.match(route,/crypto\.createHmac\("sha256"/);
 assert.match(route,/crypto\.timingSafeEqual/);
 assert.match(route,/expires_at>now\(\) AND attempts<5/);
 assert.match(route,/code_hash=NULL/);
 assert.match(route,/otpEvidenceId/);
 assert.match(route,/signed_email_otp/);
 assert.match(executor,/QRIS894_TRUSTED_REPORT_DIGEST_MISMATCH/);
});
test("fixed accepted screenshot is cryptographically bound without impersonating original bank PDF",()=>{
  const screenshotSha="87a92d520b92b7dd05f70f9003c5c9d80053cec672a73a83d2fce0cf051612eb";
  assert.match(route,/const APPROVED_SCREENSHOT_SHA256 = "/);
  assert.ok(route.includes(screenshotSha));
  assert.ok(executor.includes(screenshotSha));
  assert.match(route,/digest !== APPROVED_SCREENSHOT_SHA256/);
  assert.match(route,/report_source_type:"user_attested_screenshot"/);
  assert.match(executor,/md.report_source_type !== "user_attested_screenshot"/);
});
test("separate explicit execute requires signed Owner identity, scoped approval and never approves bank",()=>{
 assert.match(route,/currentOwnerEmail\(req\)/);
 assert.match(route,/executeApprovedDevMandiri894Correction\(client/);
 assert.match(route,/approvalRequestId/);
 assert.match(route,/approved_at>now\(\)-interval '10 minutes'/);
 assert.match(route,/QRIS894_OWNER_APPROVAL_REQUIRED/);
 assert.doesNotMatch(route,/UPDATE public\.bank_mutations|UPDATE sport_center\.accounting_journals/);
});
test("default-off runtime cannot override project or purpose from request",()=>{
 assert.match(route,/\.hostname\.includes\(DEV_REF\)/);
 assert.match(route,/report_gross:510000,report_discount:3150,report_net:506850/);
 assert.match(route,/payment_method='QRIS'/);
 assert.match(route,/expected_settlement_date='2026-11-14'/);
 assert.doesNotMatch(route,/app\.post\(|req\.body\?\.companyId/);
});
