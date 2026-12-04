import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const sql=readFileSync(new URL("./qris894-dedicated-finance-role-dev.sql",import.meta.url),"utf8");
const route=readFileSync(new URL("../../artifacts/api-server/src/routes/qrisMdrCorrection894Dev.ts",import.meta.url),"utf8");
const exec=readFileSync(new URL("./execute-approved-dev-mandiri-894-correction.mjs",import.meta.url),"utf8");

test("dedicated correction role is dormant, with no superuser/RLS bypass or new secrets",()=>{
 assert.match(sql,/CREATE ROLE sc_qris894_dev_finance NOLOGIN NOINHERIT NOBYPASSRLS/);
 assert.match(sql,/ALTER ROLE sc_qris894_dev_finance NOLOGIN NOINHERIT NOBYPASSRLS/);
 assert.match(sql,/CONNECTION LIMIT 1/);
 assert.doesNotMatch(sql,/GRANT ALL|SUPERUSER|BYPASSRLS\s*;/);
 assert.doesNotMatch(sql,/PASSWORD\s+'/i);
});
test("business data is never seeded and PROD project identity is blocked",()=>{
 assert.match(sql,/sc_booking_dev_737/);
 assert.match(sql,/id=17 AND company_id=1 AND is_active AND account_number='1640006707220'/);
 assert.match(sql,/QRIS894_DEV_PROJECT_IDENTITY_GUARD/);
 assert.doesNotMatch(sql,/INSERT INTO public\.bank_mutations|INSERT INTO sport_center\.sport_payments|UPDATE public\.bank_mutations/);
});
test("the Owner OTP is isolated from BizPortal and AI Core's shared OTP table",()=>{
 assert.match(sql,/CREATE TABLE IF NOT EXISTS sport_center\.qris894_owner_otp/);
 assert.match(sql,/ALTER TABLE sport_center\.qris894_owner_otp ENABLE ROW LEVEL SECURITY/);
 assert.match(route,/sport_center\.qris894_owner_otp/);
 assert.match(exec,/sport_center\.qris894_owner_otp/);
 for(const item of [sql,route,exec])assert.doesNotMatch(item,/public\.bizportal_email_otp_codes/);
});
test("the dedicated route cannot fall back to booking role or connect to PROD",()=>{
 assert.match(route,/QRIS894_FINANCE_DATABASE_URL_DEV/);
 assert.match(route,/login\.split\("\."\)\[0\] !== "sc_qris894_dev_finance"/);
 assert.match(exec,/String\(cp\.user \?\? ""\)\.split\("\."\)\[0\] === "sc_qris894_dev_finance"/);
 assert.match(route,/DEV_REF = "xssrfshdrtdfupgqwfdw"/);
 assert.doesNotMatch(route,/const raw = process\.env\.SUPABASE_DATABASE_URL_DEV/);
 assert.match(exec,/QRIS894_DEV_WRITE_ENABLED/);
});
test("journal updates cannot alter gross/debit/credit/status or other payments",()=>{
 assert.match(sql,/GRANT UPDATE \(mdr_rate,mdr_amount,net_amount\) ON sport_center\.sport_payments/);
 assert.match(sql,/payment_id=895/);
 assert.match(sql,/id IN \(895,896\)/);
 assert.doesNotMatch(sql,/GRANT UPDATE \(gross_amount|GRANT UPDATE \(debit_amount|GRANT UPDATE \(status/);
 assert.match(sql,/report_gross=510000 AND report_discount=3150 AND report_net=506850/);
});
