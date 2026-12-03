import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { executeApprovedDevMandiri894Correction } from "./execute-approved-dev-mandiri-894-correction.mjs";
const source = readFileSync(new URL("./execute-approved-dev-mandiri-894-correction.mjs", import.meta.url),"utf8");
const ddl = readFileSync(new URL("../../artifacts/api-server/migrations/20261203_qris_mdr_source_correction_audit_894.sql", import.meta.url),"utf8");
test("financial correction is disabled without explicit DEV gate before a database call",async()=>{
 const oldEnv=process.env.APP_ENV,oldFlag=process.env.QRIS894_DEV_WRITE_ENABLED;
 try{
  process.env.APP_ENV="production";process.env.QRIS894_DEV_WRITE_ENABLED="true";
  let queries=0;const db={query:async()=>{queries++;throw Error("MUST_NOT_QUERY");}};
  await assert.rejects(executeApprovedDevMandiri894Correction(db,{approvalRequestId:1}),/QRIS894_DEV_WRITE_DISABLED/);
  assert.equal(queries,0);
 }finally{
  if(oldEnv===undefined)delete process.env.APP_ENV;else process.env.APP_ENV=oldEnv;
  if(oldFlag===undefined)delete process.env.QRIS894_DEV_WRITE_ENABLED;else process.env.QRIS894_DEV_WRITE_ENABLED=oldFlag;
 }
});
test("requires purpose-verified OTP and bank/source locks, not login OTP",()=>{
 assert.match(source,/qris-mdr-source-correction:1:434494:2026-11-14/);
 assert.match(source,/o\.verified_at BETWEEN o\.created_at AND o\.expires_at/);
 assert.match(source,/a\.approval_type|a\.approver_role/);
 assert.match(source,/FOR UPDATE OF a/);
 assert.match(source,/FOR UPDATE/);
 assert.match(source,/QRIS894_ACTIVE_SETTLEMENT_EXISTS/);
 assert.match(source,/QRIS894_BANK_ALREADY_MATCHED/);
 assert.match(source,/QRIS894_JOURNAL_SOURCE_DRIFT/);
});
test("source writes are atomic, amount constrained and preserve posted journal financial entries",()=>{
 assert.match(source,/await db\.query\("BEGIN"\)/);
 assert.match(source,/await db\.query\("COMMIT"\)/);
 assert.match(source,/await db\.query\("ROLLBACK"\)/);
 assert.match(source,/mdr_rate=0\.007,mdr_amount=700/);
 assert.match(source,/WHEN 895 THEN 99300 WHEN 896 THEN 30000/);
 assert.match(source,/QRIS894_READBACK_FAILED/);
 assert.match(source,/QRIS894_JOURNAL_METADATA_READBACK_FAILED/);
 assert.doesNotMatch(source,/UPDATE sport_center\.accounting_journals|DELETE FROM sport_center\.accounting_journals|UPDATE public\.bank_mutations/);
});
test("Mandiri payment account matches the verified active company bank account",()=>{
 assert.match(source,/public\.company_bank_accounts/);
 assert.match(source,/id::text=\$1 AND company_id=1 AND is_active=true/);
 assert.match(source,/account_number=\$2 LIMIT 1/);
 assert.match(source,/String\(bank\.bank_account_id\),bankAccount/);
 assert.match(source,/QRIS894_REGISTERED_BANK_ACCOUNT_MISMATCH/);
});
test("financial correction audit is append-only and public privileges are revoked",()=>{
 assert.match(ddl,/correction_key text not null unique/);
 assert.match(ddl,/before_values jsonb not null/);
 assert.match(ddl,/after_values jsonb not null/);
 assert.match(ddl,/before update or delete/i);
 assert.match(ddl,/enable row level security/i);
 assert.match(ddl,/revoke all on table/i);
});
