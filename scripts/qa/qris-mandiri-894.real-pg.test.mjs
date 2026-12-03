import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {executeApprovedDevMandiri894Correction} from "./execute-approved-dev-mandiri-894-correction.mjs";
const requireApi=createRequire(new URL("../../artifacts/api-server/package.json",import.meta.url));
const {Client}=requireApi("pg");
const url=new URL(process.env.QRIS894_TEST_DATABASE_URL??"postgres://invalid:invalid@invalid.invalid/invalid");
if(url.hostname!=="127.0.0.1" || url.pathname!=="/qris894_ci" || url.username!=="postgres")throw Error("QRIS894_TEST_DISPOSABLE_LOCALHOST_ONLY");
const client=new Client({connectionString:url.toString()});
const migration=readFileSync(new URL("../../artifacts/api-server/migrations/20261203_qris_mdr_source_correction_audit_894.sql",import.meta.url),"utf8");
const schema=[
"CREATE SCHEMA sport_center",
"CREATE TABLE public.bank_mutations(id integer primary key,company_id integer,transaction_date date,amount numeric,status text,direction text,bank_account_id text)",
"CREATE TABLE public.company_bank_accounts(id integer primary key,company_id integer,bank_name text,account_number text,is_active boolean)",
"CREATE TABLE public.approval_requests(id integer primary key,company_id integer,module text,doc_type text,doc_id integer,approved_by text,approved_at timestamptz,status text,approver_role text,approval_type text,metadata jsonb)",
"CREATE TABLE public.bizportal_email_otp_codes(id integer primary key,email text,purpose text,attempts integer,verified_at timestamptz,created_at timestamptz,expires_at timestamptz)",
"CREATE TABLE public.bank_reconciliation_matches(id integer primary key,mutation_id integer,status text)",
"CREATE TABLE sport_center.sport_payments(id integer primary key,company_id integer,amount numeric,mdr_rate numeric,mdr_amount numeric,net_amount numeric,payment_method text,payment_provider text,status text,settlement_status text,expected_settlement_date text,bank_account_id text,settlement_rule_version text)",
"CREATE TABLE sport_center.payment_settlement_batches(id bigint primary key,status text)",
"CREATE TABLE sport_center.payment_settlement_items(id bigint primary key,settlement_id bigint,payment_id integer,item_status text)",
"CREATE TABLE sport_center.accounting_journals(id integer primary key,payment_id integer,company_id integer,journal_type text,status text,gross_amount numeric,mdr_rate numeric,mdr_amount numeric,debit_amount numeric,credit_revenue_amount numeric)",
"CREATE TABLE sport_center.accounting_journal_lines(id integer primary key,journal_id integer,line_type text,amount numeric)",
`CREATE FUNCTION sport_center.fixture_journal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
IF OLD.status='posted' AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.gross_amount IS DISTINCT FROM OLD.gross_amount OR NEW.debit_amount IS DISTINCT FROM OLD.debit_amount OR NEW.credit_revenue_amount IS DISTINCT FROM OLD.credit_revenue_amount)
THEN RAISE EXCEPTION 'FIXTURE_POSTED_GL_IMMUTABLE'; END IF;
IF OLD.status='posted' AND (NEW.mdr_rate IS DISTINCT FROM OLD.mdr_rate OR NEW.mdr_amount IS DISTINCT FROM OLD.mdr_amount)
  AND current_setting('sport_center.allow_posted_accounting_metadata_correction',true) IS DISTINCT FROM 'on'
THEN RAISE EXCEPTION 'FIXTURE_POSTED_METADATA_GUARD'; END IF;
RETURN NEW;
END; $$`,
"CREATE TRIGGER fixture_guard_journal BEFORE UPDATE ON sport_center.accounting_journals FOR EACH ROW EXECUTE FUNCTION sport_center.fixture_journal_guard()",
`CREATE FUNCTION sport_center.fixture_payment_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.status='confirmed' AND (current_setting('sport_center.allow_posted_payment_metadata_correction',true) IS DISTINCT FROM 'on'
 OR current_setting('sport_center.allow_posted_accounting_metadata_correction',true) IS DISTINCT FROM 'on') THEN
 RAISE EXCEPTION 'FIXTURE_FINANCIAL_METADATA_GUARD'; END IF;
 UPDATE sport_center.accounting_journals SET mdr_rate=NEW.mdr_rate,mdr_amount=NEW.mdr_amount
 WHERE payment_id=NEW.id AND journal_type='payment_confirmed' AND status='posted';
 RETURN NEW;
END; $$`,
"CREATE TRIGGER fixture_payment_mdr_sync AFTER UPDATE OF mdr_rate,mdr_amount ON sport_center.sport_payments FOR EACH ROW EXECUTE FUNCTION sport_center.fixture_payment_sync()",
`CREATE FUNCTION sport_center.fixture_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF current_setting('qris894.fail_audit',true)='on' THEN RAISE EXCEPTION 'INJECTED_AUDIT_FAILURE'; END IF; RETURN NEW; END; $$`,
"INSERT INTO public.bank_mutations VALUES(434494,1,'2026-11-14',506850,'unmatched','IN','17')",
"INSERT INTO public.company_bank_accounts VALUES(17,1,'Bank Mandiri','1640006707220',true)",
"INSERT INTO sport_center.sport_payments VALUES(894,1,350000,0.007,2450,347550,'QRIS','mandiri_direct','confirmed','unsettled','2026-11-14','1640006707220','PROD-MANDIRI-SC-20260831-v1'),(895,1,100000,0,0,100000,'QRIS','mandiri_direct','confirmed','unsettled','2026-11-14','1640006707220','PROD-MANDIRI-SC-20260831-v1'),(896,1,30000,0,0,0,'QRIS','mandiri_direct','confirmed','unsettled','2026-11-14','1640006707220','PROD-MANDIRI-SC-20260831-v1'),(897,1,30000,0,0,30000,'QRIS','mandiri_direct','confirmed','unsettled','2026-11-14','1640006707220','PROD-MANDIRI-SC-20260831-v1')",
"INSERT INTO sport_center.accounting_journals VALUES(7230,894,1,'payment_confirmed','posted',350000,0.007,2450,350000,350000),(7231,895,1,'payment_confirmed','posted',100000,0,0,100000,100000),(7234,896,1,'payment_confirmed','posted',30000,0,0,30000,30000),(7251,897,1,'payment_confirmed','posted',30000,0,0,30000,30000)",
"INSERT INTO sport_center.accounting_journal_lines VALUES(1,7230,'debit',350000),(2,7230,'credit',350000),(3,7231,'debit',100000),(4,7231,'credit',100000),(5,7234,'debit',30000),(6,7234,'credit',30000),(7,7251,'debit',30000),(8,7251,'credit',30000)",
"INSERT INTO public.bizportal_email_otp_codes VALUES(501,'owner@example.invalid','qris-mdr-source-correction:1:434494:2026-11-14',0,now(),now()-interval '1 minute',now()+interval '4 minutes')",
"INSERT INTO public.approval_requests VALUES(501,1,'sport_center','qris_mdr_source_correction',434494,'owner@example.invalid',now(),'approved','owner','signed_email_otp',jsonb_build_object('otpEvidenceId','501','purpose','qris_mdr_source_correction_894','report_sha256','87a92d520b92b7dd05f70f9003c5c9d80053cec672a73a83d2fce0cf051612eb','report_source_type','user_attested_screenshot','report_date','2026-11-14','report_gross',510000,'report_discount',3150,'report_net',506850))"
];
before(async()=>{
 await client.connect();
 for(const q of schema)await client.query(q);
 await client.query(migration);
 await client.query("CREATE TRIGGER fixture_fail_audit BEFORE INSERT ON sport_center.qris_mdr_source_correction_audit FOR EACH ROW EXECUTE FUNCTION sport_center.fixture_audit_failure()");
 process.env.APP_ENV="development";
 process.env.QRIS894_DEV_WRITE_ENABLED="true";
 process.env.QRIS894_DISPOSABLE_TEST="true";
 process.env.QRIS894_REPORT_SHA256_DEV="87a92d520b92b7dd05f70f9003c5c9d80053cec672a73a83d2fce0cf051612eb";
 process.env.SUPABASE_DATABASE_URL_DEV="postgresql://fixture:xssrfshdrtdfupgqwfdw@127.0.0.1/only-local-ci";
});
after(async()=>{
 await client.query("DROP SCHEMA sport_center CASCADE");
 for(const name of ["bank_mutations","company_bank_accounts","approval_requests","bizportal_email_otp_codes","bank_reconciliation_matches"])await client.query(`DROP TABLE public.${name}`);
 await client.end();
});
const execute=()=>executeApprovedDevMandiri894Correction(client,{approvalRequestId:501});
const snapshot=async()=>({
 payments:(await client.query("SELECT id,mdr_rate,mdr_amount,net_amount FROM sport_center.sport_payments ORDER BY id")).rows,
 journals:(await client.query("SELECT id,mdr_amount,gross_amount,debit_amount,credit_revenue_amount,status FROM sport_center.accounting_journals ORDER BY id")).rows,
 lines:(await client.query("SELECT id,journal_id,line_type,amount FROM sport_center.accounting_journal_lines ORDER BY id")).rows,
 audit:Number((await client.query("SELECT count(*) n FROM sport_center.qris_mdr_source_correction_audit")).rows[0].n)
});
test("wrong trusted report digest rejects without modifying source",async()=>{
 const baseline=await snapshot();
 process.env.QRIS894_REPORT_SHA256_DEV="b".repeat(64);
 try{await assert.rejects(execute(),/QRIS894_TRUSTED_REPORT_DIGEST_MISMATCH/);}
 finally{process.env.QRIS894_REPORT_SHA256_DEV="87a92d520b92b7dd05f70f9003c5c9d80053cec672a73a83d2fce0cf051612eb";}
 assert.deepEqual(await snapshot(),baseline);
});
test("wrong bank amount rejects and preserves source",async()=>{
 const baseline=await snapshot();
 await client.query("UPDATE public.bank_mutations SET amount=506849 WHERE id=434494");
 await assert.rejects(execute(),/GROSS_BANK_REPORT_MISMATCH/);
 assert.deepEqual(await snapshot(),baseline);
 await client.query("UPDATE public.bank_mutations SET amount=506850 WHERE id=434494");
});
test("expired purpose-bound OTP rejects and leaves financials intact",async()=>{
 const baseline=await snapshot();
 await client.query("UPDATE public.bizportal_email_otp_codes SET expires_at=now()-interval '1 minute' WHERE id=501");
 try {
  await assert.rejects(execute(),/QRIS894_OWNER_REPORT_OTP_REQUIRED/);
  assert.deepEqual(await snapshot(),baseline);
 } finally {
  await client.query("UPDATE public.bizportal_email_otp_codes SET expires_at=now()+interval '4 minutes' WHERE id=501");
 }
});
test("registered Mandiri account mismatch rejects before any financial write",async()=>{
 const baseline=await snapshot();
 await client.query("UPDATE public.company_bank_accounts SET is_active=false WHERE id=17");
 try {
  await assert.rejects(execute(),/QRIS894_REGISTERED_BANK_ACCOUNT_MISMATCH/);
  assert.deepEqual(await snapshot(),baseline);
 } finally {
  await client.query("UPDATE public.company_bank_accounts SET is_active=true WHERE id=17");
 }
});
test("bank mutation must link to the same active Mandiri registry account",async()=>{
 const baseline=await snapshot();
 await client.query("UPDATE public.bank_mutations SET bank_account_id='2' WHERE id=434494");
 try{
  await assert.rejects(execute(),/QRIS894_REGISTERED_BANK_ACCOUNT_MISMATCH/);
  assert.deepEqual(await snapshot(),baseline);
 }finally{
  await client.query("UPDATE public.bank_mutations SET bank_account_id='17' WHERE id=434494");
 }
});
test("failure inserting audit rolls back payment metadata and posted journal metadata",async()=>{
 const baseline=await snapshot();
 await client.query("SELECT set_config('qris894.fail_audit','on',false)");
 try{await assert.rejects(execute(),/INJECTED_AUDIT_FAILURE/);}
 finally{await client.query("SELECT set_config('qris894.fail_audit','off',false)");}
 assert.deepEqual(await snapshot(),baseline);
});
test("Owner-scoped correction writes once, preserves posted GL and matches bank net",async()=>{
 const baseline=await snapshot();
 const result=await execute();
 assert.equal(result.status,"recorded_dev");
 const next=await snapshot();
 assert.equal(next.audit,1);
 assert.equal(next.payments.find(x=>x.id===895).mdr_amount,"700");
 assert.equal(next.payments.find(x=>x.id===895).net_amount,"99300");
 assert.equal(next.payments.find(x=>x.id===896).net_amount,"30000");
 assert.equal(next.journals.find(x=>x.id===7231).mdr_amount,"700");
 assert.ok(next.journals.every(x=>x.status==="posted"));
 assert.deepEqual(next.lines,baseline.lines);
 assert.deepEqual(next.journals.map(x=>[x.id,x.gross_amount,x.debit_amount,x.credit_revenue_amount]),
 baseline.journals.map(x=>[x.id,x.gross_amount,x.debit_amount,x.credit_revenue_amount]));
 assert.equal(next.payments.reduce((sum,x)=>sum+Number(x.mdr_amount),0),3150);
});
test("idempotent replay never writes again",async()=>{
 const before=await snapshot();
 const replay=await execute();
 assert.equal(replay.status,"already_corrected");
 assert.deepEqual(await snapshot(),before);
});
test("the audit cannot be updated or deleted",async()=>{
 await assert.rejects(client.query("UPDATE sport_center.qris_mdr_source_correction_audit SET report_discount=0"),/QRIS_MDR_CORRECTION_AUDIT_IMMUTABLE/);
 await assert.rejects(client.query("DELETE FROM sport_center.qris_mdr_source_correction_audit"),/QRIS_MDR_CORRECTION_AUDIT_IMMUTABLE/);
});
