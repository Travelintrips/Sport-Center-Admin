import { jest, beforeAll, afterAll, beforeEach, test, expect } from "@jest/globals";
import express from "express";
import request from "supertest";
import { Pool } from "pg";
import { PgDialect, pgSchema, integer, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/node-postgres";
import { DEV_DISABLED_FLAGS,isAllowedDevStagingRequest } from "../../lib/devStagingSafety";
import { readFileSync } from "node:fs";
import { bayuDelegationProof } from "../../lib/bayuFinanceDelegationProof";

const uri=new URL(process.env.BAYU_PREFLIGHT_REALPG_TEST_URL??"postgresql://invalid:invalid@invalid.invalid/invalid");
if(process.env.NODE_ENV!=="test" || uri.hostname!=="127.0.0.1" || uri.port!=="55486"
  || uri.pathname!=="/bayu_preflight_ci" || decodeURIComponent(uri.username)!=="postgres"){
 throw new Error("BAYU_REALPG_LOCALHOST_ONLY");
}
const pool=new Pool({connectionString:uri.toString(),max:3});
const dialect=new PgDialect();
// Real auth code below uses this disposable fixture, not a live token or DB.
const fixtureAuthDb=drizzle(pool);
const fixtureUsers=pgSchema("sport_center").table("users",{id:integer("id"),role:text("role"),accountStatus:text("account_status")});
let useActualAuth=false;
// QA-only source access contract against a disposable PostgreSQL instance.
// The restrictive policy must still apply if an existing PUBLIC permissive
// policy is present. Scope includes a potentially unexpected related reversal,
// not just the expected original IDs. Never apply this fixture to DEV or PROD.
const bayuSourceReadScopes: ReadonlyArray<readonly [string,string,string]> = [
  [
    "sport_center.sport_memberships",
    "id,start_date,end_date,status",
    "id=80"
  ],
  [
    "sport_center.sport_membership_payments",
    "id,membership_id,period_start,period_end,status,payment_proof_url,payment_date",
    "membership_id=80"
  ],
  [
    "sport_center.sport_payments",
    "id,source_membership_payment_id,booking_id,settlement_status,status,paid_at",
    "source_membership_payment_id IN (SELECT id FROM sport_center.sport_membership_payments WHERE membership_id=80)"
  ],
  [
    "sport_center.sport_bookings",
    "id,membership_payment_id,booking_date",
    "membership_payment_id IN (SELECT id FROM sport_center.sport_membership_payments WHERE membership_id=80) OR id IN (SELECT booking_id FROM sport_center.sport_payments WHERE source_membership_payment_id IN (SELECT id FROM sport_center.sport_membership_payments WHERE membership_id=80))"
  ],
  [
    "sport_center.accounting_journals",
    "id,booking_id,payment_id,status,is_reversal,debit_amount,credit_revenue_amount,credit_ppn_amount,reversal_of_id,journal_date,company_id",
    "id=1128 OR reversal_of_id=1128"
  ],
  [
    "sport_center.bank_mutations",
    "id,matched_order_id,credit_amount,provider_order_id",
    "matched_order_id=1347 AND credit_amount=300000 AND provider_order_id='SC-MBP-75'"
  ],
  [
    "sport_center.qris_email_transactions_dev",
    "id,amount,match_status,provider_reference,issuer_rrn,acquirer",
    "id=16"
  ],
  [
    "public.sport_payments",
    "id,payment_number,posting_status,accounting_payment_id,amount",
    "id=205515"
  ],
  [
    "public.accounting_payments",
    "id,entry_id,journal_id,status,void_entry_id,amount",
    "id=11628"
  ],
  [
    "public.accounting_entries",
    "id,journal_id,source_id,status,total_debit,total_credit,is_voided,is_reversed,voided_at,date,company_id,branch_id,division_id,source_module,source,previous_entry_id,entry_number,void_entry_id",
    "company_id=1 AND (id IN (33443,33462) OR (source::text='historical_duplicate_reversal' AND source_id IN (33443,33462)) OR previous_entry_id IN (33443,33462))"
  ],
  [
    "public.accounting_entry_lines",
    "id,entry_id,account_id,debit,credit,company_id",
    "company_id=1 AND entry_id IN (33443,33462)"
  ],
  ["sport_center.users","id,email,role,account_status","id=9001"],
  ["public.users","id,email,role,system_role,is_active,status,company_id","id=9002"],
  ["public.fleet_ledger_entries","id,company_id,account_id,debit,credit,source_type,source_id,source_ref,ledger_date,period,is_voided",
    "company_id=1 AND ((source_type='sport_center_payment' AND source_id IN(530,540)) OR (source_type='historical_duplicate_reversal' AND source_id IN(33443,33462)) OR EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id IN(33443,33462) AND e.company_id=1 AND e.entry_number=fleet_ledger_entries.source_ref))"],
  [
    "public.financial_periods",
    "company_id,year,month,is_closed",
    "company_id=1 AND year=2026 AND month BETWEEN 9 AND 12"
  ],
  [
    "public.accounting_period_locks",
    "company_id,year,month,status",
    "company_id IN (0,1) AND year=2026 AND month BETWEEN 9 AND 12"
  ],
  [
    "public.financial_closings",
    "company_id,period,status",
    "company_id=1 AND period IN ('2026-09','2026-10','2026-11','2026-12')"
  ],
  [
    "sport_center.accounting_period_locks",
    "period_start,period_end,is_locked",
    "period_start < date '2027-01-01' AND period_end >= date '2026-09-01'"
  ],
  [
    "sport_center.bank_reconciliation_closing",
    "company_id,period_year,period_month,status",
    "(company_id IS NULL OR company_id=1) AND period_year=2026 AND period_month BETWEEN 9 AND 12"
  ],
  [
    "sport_center.accounting_journal_lines",
    "id,journal_id,line_type,account_code,account_name,amount",
    "journal_id=1128"
  ],
  [
    "sport_center.tax_transactions",
    "id,reference_id,reference_type,reference_number,transaction_date,status,transaction_type,tax_code,tax_rate,dpp,tax_amount,dpp_nilai_lain,grand_total,reversal_of_id",
    "(reference_type='sport_center_payment' AND reference_id IN (530,540)) OR reversal_of_id IN (5392,5421)"
  ],
  [
    "public.gl_tax_lines",
    "id,accounting_entry_id,company_id,tax_type,rate,base_amount,tax_amount,direction,period,entity_type,entity_id,is_reported,reported_at",
    "accounting_entry_id IN (33443,33462) OR (entity_type='historical_duplicate_reversal' AND entity_id IN ('3972','3982'))"
  ]
];
let scopedSourceRead=false;
let queried=0;
let writeAttempted=false;
let reviewRequestEnabled=false;
let projectionPreviewEnabled=false;
let lastTransactionWasReadOnly=false;
const txMock=jest.fn(async (fn:(tx:any)=>Promise<unknown>)=>{
 const client=await pool.connect();
 await client.query("BEGIN");
 try {
  if(scopedSourceRead)await client.query("SET LOCAL ROLE bayu_source_read_qa");
  const ret=await fn({execute:async (fragment:any)=>{
   const compiled=dialect.sqlToQuery(fragment);
   queried++;
   const result=await client.query(compiled.sql,compiled.params);
   if(/SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY/i.test(compiled.sql)){
    const status=await client.query("SELECT current_setting('transaction_read_only') AS value");
    lastTransactionWasReadOnly=status.rows[0]?.value==="on";
   }
   if(/^\s*(?:INSERT|UPDATE|DELETE|TRUNCATE)/i.test(compiled.sql))writeAttempted=true;
   return {rows:result.rows};
  }});
  await client.query("COMMIT");
  return ret;
 }catch(e){await client.query("ROLLBACK");throw e}
 finally{client.release()}
});
jest.unstable_mockModule("@workspace/db",()=>Object.fromEntries([
 "db","usersTable","gymMembershipsTable","membershipPaymentsTable","paymentsTable","publicMembershipsTable",
 "gymCheckinsTable","bookingsTable","bookingHistoryTable","facilitiesTable"
].map(name=>[name,name==="db"?{transaction:txMock,select:fixtureAuthDb.select.bind(fixtureAuthDb)}:name==="usersTable"?fixtureUsers:{}])));
// The localhost fixture guard above must pass before this synthetic-only key
// is set. Import actual auth once; keep legacy test-role stubs only for the
// existing contract tests. The new ingress check uses the real middleware.
process.env.SESSION_SECRET="bayu-disposable-postgres-http-auth-only-test-secret";
const fixtureAuth=await import("../../lib/auth.js");
jest.unstable_mockModule("../../lib/auth",()=>({
 adminMiddleware:(req:any,res:any,next:any)=>{
  if(useActualAuth){fixtureAuth.adminMiddleware(req,res,next);return;}
  req.user={role:String(req.headers["x-test-role"]||"anonymous"),userId:Number(req.headers["x-test-user"]||9001)};next();
 }
}));
jest.unstable_mockModule("../../lib/bayuFinanceReviewRequestEnvironment",()=>({bayuFinanceReviewRequestEnabled:()=>reviewRequestEnabled,bayuProjectionReviewPreviewEnabled:()=>reviewRequestEnabled&&projectionPreviewEnabled}));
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
let routeForStagedPreview:ReturnType<typeof express.Router>;
let fixtureOwned=false;
beforeAll(async()=>{
 const setupClient=await pool.connect();
 let transactionStarted=false;
 try {
  const empty=await setupClient.query(
    "SELECT to_regnamespace('sport_center') IS NULL AND " +
    "to_regclass('public.sport_payments') IS NULL AND " +
    "to_regclass('public.accounting_payments') IS NULL AND " +
    "to_regclass('public.accounting_entries') IS NULL AND " +
    "to_regclass('public.accounting_entry_lines') IS NULL AND "+
    "to_regclass('public.financial_periods') IS NULL AND to_regclass('public.accounting_period_locks') IS NULL AND to_regclass('public.financial_closings') IS NULL AND to_regclass('public.gl_tax_lines') IS NULL AND to_regclass('public.users') IS NULL AND to_regclass('public.approval_requests') IS NULL AND to_regclass('public.user_allowed_companies') IS NULL AND to_regclass('public.bizportal_email_otp_codes') IS NULL AS empty"
  );
  if(!empty.rows[0]?.empty)throw Error("BAYU_REALPG_FIXTURE_NOT_EMPTY");
  await setupClient.query("BEGIN");
  transactionStarted=true;
  await setupClient.query(`
 CREATE SCHEMA sport_center;
 CREATE TABLE sport_center.users(id integer PRIMARY KEY,email text,role text,account_status text);
 CREATE TABLE public.users(id integer PRIMARY KEY,email text,role text,system_role text,is_active boolean,status text,company_id integer);
 CREATE TABLE public.user_allowed_companies(user_id text,company_id integer);
 CREATE TABLE public.bizportal_email_otp_codes(id bigserial PRIMARY KEY,email text,purpose text,code_hash text,verified_at timestamptz);
 CREATE TABLE public.approval_requests(id bigserial PRIMARY KEY,company_id integer,module text,doc_type text,doc_id integer,doc_number text,
  requested_by text,status text,approver_role text,approval_type text,metadata jsonb,approved_by text,approved_at timestamptz,decided_by text,decided_at timestamptz);
 INSERT INTO sport_center.users VALUES(9001,'qa-owner@example.invalid','owner','active');
 INSERT INTO public.users VALUES(9002,'qa-owner@example.invalid','super_admin','super_admin',true,'active',NULL);

 CREATE TABLE public.sport_payments(id integer PRIMARY KEY,payment_number text,posting_status text,
   accounting_payment_id integer,amount numeric);
 CREATE TABLE public.accounting_payments(id integer PRIMARY KEY,entry_id integer,journal_id integer,
   status text,void_entry_id integer,amount numeric);
 CREATE TABLE public.accounting_entries(id integer PRIMARY KEY,journal_id integer,source_id integer,
   status text,total_debit numeric,total_credit numeric,is_voided boolean,is_reversed boolean);
 CREATE TABLE public.accounting_entry_lines(id integer PRIMARY KEY,entry_id integer,account_id integer,
   debit numeric,credit numeric);
 CREATE TABLE sport_center.sport_memberships(id integer PRIMARY KEY,start_date text,end_date text,status text);
 CREATE TABLE sport_center.sport_membership_payments (
  id integer PRIMARY KEY, membership_id integer NOT NULL, period_start text NOT NULL,
  period_end text NOT NULL, status text NOT NULL, payment_proof_url text,payment_date text);
 CREATE TABLE sport_center.sport_bookings(id integer PRIMARY KEY,membership_payment_id integer,booking_date text);
 CREATE TABLE sport_center.sport_payments(id integer PRIMARY KEY,source_membership_payment_id integer,
   booking_id integer,settlement_status text,status text,paid_at timestamptz);
 CREATE TABLE sport_center.accounting_journals(id integer PRIMARY KEY,booking_id integer,
   payment_id integer,status text,is_reversal boolean,debit_amount numeric,
   credit_revenue_amount numeric,credit_ppn_amount numeric,reversal_of_id integer);
 CREATE TABLE sport_center.bank_mutations(id integer PRIMARY KEY,matched_order_id integer,
   credit_amount numeric,provider_order_id text);
 CREATE TABLE sport_center.qris_email_transactions_dev(id integer PRIMARY KEY,amount numeric,
   match_status text,provider_reference text,issuer_rrn text,acquirer text);
 INSERT INTO sport_center.sport_memberships VALUES(80,'2026-12-11','2027-01-11','active');
 INSERT INTO sport_center.sport_membership_payments VALUES
 (36,80,'2026-08-03','2026-09-03','confirmed','proof-36',NULL),
 (46,80,'2026-09-08','2026-10-08','confirmed','proof-46',NULL),
 (51,80,'2026-10-09','2026-11-09','confirmed','proof-51',NULL),
 (75,80,'2026-11-10','2026-12-10','confirmed','proof-75',NULL),
 (138,80,'2026-12-11','2027-01-11','confirmed','proof-138','2026-12-15');
 INSERT INTO sport_center.sport_bookings VALUES(733,36,'2026-08-03'),(758,46,'2026-09-08'),(791,51,'2026-10-09'),(1347,75,'2026-10-05'),(1890,138,'2026-12-11');
 INSERT INTO sport_center.sport_payments VALUES
 (512,36,733,'settled','confirmed','2026-08-03T05:00:00Z'),(530,46,758,'settled','confirmed','2026-09-08T02:04:54Z'),(540,51,791,'unsettled','confirmed','2026-05-07T17:00:00Z'),(731,75,1347,'settled','confirmed','2026-10-05T09:11:38Z'),(926,138,1890,'unsettled','confirmed','2026-12-14T23:07:28Z');
 INSERT INTO sport_center.accounting_journals VALUES
 (1128,791,540,'posted',false,300000,270270.27,29729.73,NULL);
 INSERT INTO sport_center.bank_mutations VALUES(688,1347,300000,'SC-MBP-75');
 INSERT INTO sport_center.qris_email_transactions_dev VALUES
 (16,300000,'unmatched','630648744192',NULL,'MANDIRI');
 INSERT INTO public.sport_payments VALUES
 (205515,'SCPAY-SC-540','posted',11628,300000);
 INSERT INTO public.accounting_payments VALUES
 (11628,33462,8194,'posted',NULL,300000);
 INSERT INTO public.accounting_entries VALUES
 (33443,8194,530,'posted',300000,300000,false,false),
 (33462,8194,540,'posted',300000,300000,false,false);
 INSERT INTO public.accounting_entry_lines VALUES
 (17658,33462,75590,300000,0),
 (17659,33462,72354,0,270270),
 (17660,33462,49109,0,29730),
 (17612,33443,75590,300000,0),
 (17613,33443,72354,0,270270),
 (17614,33443,49109,0,29730);
 ALTER TABLE public.accounting_entries ADD COLUMN voided_at timestamptz,
   ADD COLUMN date date DEFAULT '2026-09-08', ADD COLUMN company_id integer DEFAULT 1,
   ADD COLUMN branch_id integer, ADD COLUMN division_id integer, ADD COLUMN source_module text,
   ADD COLUMN source text DEFAULT 'sport_center_payment', ADD COLUMN previous_entry_id integer;
 ALTER TABLE public.accounting_entries ADD COLUMN entry_number text, ADD COLUMN void_entry_id integer;
 UPDATE public.accounting_entries SET entry_number='QA'||id::text;
 ALTER TABLE public.accounting_entry_lines ADD COLUMN company_id integer DEFAULT 1;
 CREATE TABLE public.fleet_ledger_entries(id bigint PRIMARY KEY,company_id integer,account_id integer,debit numeric,credit numeric,
   source_type text,source_id integer,source_ref text,ledger_date date,period text,is_voided boolean);
 INSERT INTO public.fleet_ledger_entries VALUES
   (200,1,49098,300000,0,'sport_center_payment',530,'QA33443','2026-09-08','2026-09',false),
   (201,1,72354,0,270270,'sport_center_payment',530,'QA33443','2026-09-08','2026-09',false),
   (202,1,49109,0,29730,'sport_center_payment',530,'QA33443','2026-09-08','2026-09',false),
   (203,1,49098,300000,0,'sport_center_payment',540,'QA33462','2026-09-08','2026-09',false),
   (204,1,72354,0,270270,'sport_center_payment',540,'QA33462','2026-09-08','2026-09',false),
   (205,1,49109,0,29730,'sport_center_payment',540,'QA33462','2026-09-08','2026-09',false),
   (206,2,49098,300000,0,'sport_center_payment',530,'QA33443','2026-09-08','2026-09',false),
   (207,1,49098,300000,0,'sport_center_payment',999,'QA-OTHER','2026-09-08','2026-09',false);

 CREATE TABLE sport_center.accounting_journal_lines(id integer PRIMARY KEY,journal_id integer,line_type text,
   account_code text,account_name text,amount numeric);
 INSERT INTO sport_center.accounting_journal_lines VALUES
   (3391,1128,'debit','1-1024-CST','Clearing',300000),
   (3392,1128,'credit','4-1017-CST','Revenue',270270.27),
   (3393,1128,'credit','2-1020-CST','VAT',29729.73);
 CREATE TABLE sport_center.tax_transactions(id integer PRIMARY KEY,reference_id integer,reference_type text,
   reference_number text,transaction_date date,status text,transaction_type text,tax_code text,tax_rate numeric,
   dpp numeric,tax_amount numeric,dpp_nilai_lain numeric,grand_total numeric,reversal_of_id integer);
 INSERT INTO sport_center.tax_transactions VALUES
   (5392,530,'sport_center_payment','SCPAY-SC-530','2026-09-08','posted','original','PPN_OUT_11',11,270270,29730,247747.50,300000,NULL),
   (5421,540,'sport_center_payment','SCPAY-SC-540','2026-09-08','posted','original','PPN_OUT_11',11,270270,29730,247747.50,300000,NULL);
 CREATE TABLE public.gl_tax_lines(id integer PRIMARY KEY,accounting_entry_id integer,company_id integer,tax_type text,
   rate numeric,base_amount numeric,tax_amount numeric,direction text,period text,entity_type text,entity_id text,
   is_reported boolean,reported_at timestamptz);
 INSERT INTO public.gl_tax_lines VALUES
   (3972,33443,1,'PPN_OUT',11,270270,29730,'out','2026-09','sport_center_payment','530',false,NULL),
   (3982,33462,1,'PPN_OUT',11,270270,29730,'out','2026-09','sport_center_payment','540',false,NULL);
 ALTER TABLE sport_center.accounting_journals ADD COLUMN journal_date date DEFAULT '2026-09-08',
   ADD COLUMN company_id integer DEFAULT 1;
 CREATE TABLE public.financial_periods(company_id integer,year integer,month integer,is_closed boolean);
 CREATE TABLE public.accounting_period_locks(company_id integer,year integer,month integer,status text);
 CREATE TABLE public.financial_closings(company_id integer,period text,status text);
 CREATE TABLE sport_center.accounting_period_locks(period_start date,period_end date,is_locked boolean);
 CREATE TABLE sport_center.bank_reconciliation_closing(company_id integer,period_year integer,period_month integer,status text);
 `);
  // This role and its policies exist only in the synthetic fixture.
  await setupClient.query("CREATE ROLE bayu_source_read_qa NOLOGIN NOSUPERUSER NOBYPASSRLS; GRANT USAGE ON SCHEMA public,sport_center TO bayu_source_read_qa");
  for(const [table,columns,predicate] of bayuSourceReadScopes){
   await setupClient.query("ALTER TABLE "+table+" ENABLE ROW LEVEL SECURITY");
   await setupClient.query("CREATE POLICY fixture_public_permissive ON "+table+" FOR SELECT TO PUBLIC USING (true)");
   await setupClient.query("GRANT SELECT ("+columns+") ON "+table+" TO bayu_source_read_qa");
   await setupClient.query("CREATE POLICY fixture_case_restrictive ON "+table+" AS RESTRICTIVE FOR SELECT TO bayu_source_read_qa USING ("+predicate+")");
  }
  await setupClient.query("COMMIT");
  transactionStarted=false;
  fixtureOwned=true;
 }catch(err){
  if(transactionStarted)await setupClient.query("ROLLBACK").catch(()=>{});
  throw err;
 }finally{setupClient.release();}
 const {default:route}=await import("../memberships.js");
 routeForStagedPreview=route;
 app=express();
 app.use(express.json());
 app.use((req:any,_res,next)=>{req.log={error:()=>{}};next()});
 app.use(route);
},20000);
afterAll(async()=>{
 try{
  // Never clean up objects that existed before this test's successful setup.
  // In particular, a rejected nonempty database must survive unchanged.
  if(fixtureOwned){
    await pool.query("DROP SCHEMA sport_center CASCADE");
    await pool.query("DROP TABLE public.fleet_ledger_entries,public.accounting_entry_lines,public.accounting_entries,public.accounting_payments,public.sport_payments,public.financial_periods,public.accounting_period_locks,public.financial_closings,public.gl_tax_lines,public.users,public.approval_requests,public.user_allowed_companies,public.bizportal_email_otp_codes");
    await pool.query("REVOKE USAGE ON SCHEMA public FROM bayu_source_read_qa; DROP ROLE bayu_source_read_qa");
  }
 }finally{await pool.end()}
},10000);
beforeEach(()=>{useActualAuth=false;scopedSourceRead=false;reviewRequestEnabled=false;projectionPreviewEnabled=false;queried=0;writeAttempted=false;lastTransactionWasReadOnly=false;txMock.mockClear()});
test("case-scoped PostgreSQL source access preserves all snapshot checks and excludes unrelated records",async()=>{
 const url="/memberships/80/historical-correction-preflight";
 const preflight=()=>request(app).get(url).set("x-test-role","owner");
 const baseline=await preflight();
 expect(baseline.status).toBe(200);
 scopedSourceRead=true;
 const scoped=await preflight();
 expect(scoped.status).toBe(200);
 expect(scoped.body.reviewFingerprint).toBe(baseline.body.reviewFingerprint);
 expect(scoped.body).toEqual(baseline.body);
 // Other members and companies must remain invisible even if a pre-existing
 // permissive PUBLIC policy grants every row (simulated in the fixture).
 await pool.query(`
 INSERT INTO sport_center.sport_memberships VALUES(81,'2026-12-11','2027-01-11','active');
 INSERT INTO sport_center.sport_membership_payments VALUES(999,81,'2026-12-11','2027-01-11','confirmed',NULL,NULL);
 INSERT INTO sport_center.sport_bookings VALUES(999,999,'2026-12-11');
 INSERT INTO sport_center.sport_payments VALUES(999,999,999,'settled','confirmed',NULL);
 INSERT INTO public.financial_periods VALUES(2,2026,9,true);
 `);
 try{
  const client=await pool.connect();
  try {
   await client.query("BEGIN");
   await client.query("SET LOCAL ROLE bayu_source_read_qa");
   for (const [table,where] of [
    ["sport_center.sport_memberships","id=81"],
    ["sport_center.sport_membership_payments","id=999"],
    ["sport_center.sport_bookings","id=999"],
    ["sport_center.sport_payments","id=999"],
    ["public.financial_periods","company_id=2"]
   ]){
    const r=await client.query("SELECT count(*)::int AS n FROM "+table+" WHERE "+where);
    expect(r.rows[0].n).toBe(0);
   }
   await client.query("SAVEPOINT deny_write");
   await expect(client.query("UPDATE sport_center.sport_memberships SET status='inactive' WHERE id=80")).rejects.toMatchObject({code:"42501"});
   await client.query("ROLLBACK TO SAVEPOINT deny_write");
   await client.query("ROLLBACK");
  }finally{await client.query("ROLLBACK");client.release()}
  const unrelated=await preflight();
  expect(unrelated.status).toBe(200);
  expect(unrelated.body).toEqual(baseline.body);
  // Unexpected offset/reversal IDs and global locks must remain visible.
  await pool.query(`
   INSERT INTO sport_center.accounting_journals(id,booking_id,payment_id,status,is_reversal,reversal_of_id)
    VALUES(99991,791,540,'posted',true,1128),(99992,791,540,'posted',true,1128);
   INSERT INTO public.accounting_entries(id,source,source_id,previous_entry_id)
    VALUES(99991,'historical_duplicate_reversal',33462,33462);
   INSERT INTO public.gl_tax_lines(id,entity_type,entity_id) VALUES(99991,'historical_duplicate_reversal','3982');
   INSERT INTO public.accounting_period_locks VALUES(0,2026,9,'locked');
  `);
  const changed=await preflight();
  expect(changed.status).toBe(200);
  expect(changed.body.reviewFingerprint).not.toBe(baseline.body.reviewFingerprint);
  expect(changed.body.blockers).toContain("DUPLICATE_REVERSAL_DETECTED");
  expect(changed.body.blockers).toContain("PERIOD_CLOSURE_REVIEW_REQUIRED");
  scopedSourceRead=false;
  const full=await preflight();
  expect(full.status).toBe(200);
  expect(changed.body).toEqual(full.body);
  expect(writeAttempted).toBe(false);
 }finally{
  scopedSourceRead=false;
  await pool.query(`
   DELETE FROM public.accounting_period_locks WHERE company_id=0 AND year=2026 AND month=9;
   DELETE FROM public.gl_tax_lines WHERE id=99991;
   DELETE FROM public.accounting_entries WHERE id=99991;
   DELETE FROM sport_center.accounting_journals WHERE id IN(99991,99992);
   DELETE FROM public.financial_periods WHERE company_id=2;
   DELETE FROM sport_center.sport_payments WHERE id=999;
   DELETE FROM sport_center.sport_bookings WHERE id=999;
   DELETE FROM sport_center.sport_membership_payments WHERE id=999;
   DELETE FROM sport_center.sport_memberships WHERE id=81;
  `);
 }
},15000);
test("actual HTTP Owner preflight uses read-only repeatable-read PostgreSQL and never writes",async()=>{
 const before=await pool.query("SELECT period_start,period_end,status FROM sport_center.sport_membership_payments WHERE id=75");
 const result=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
 expect(result.status).toBe(200);
 expect(result.body.decision).toBe("NO_GO");
 expect(result.body.correctionPreview.executable).toBe(false);
 expect(result.body.reviewFingerprintVersion).toBe("v9");
 expect(result.body.reportingImpact.status).toBe("REPORT_DEFINITION_REVIEW_REQUIRED");
 expect(result.body.postingPeriodImpact.status).toBe("NO_CLOSINGS_OBSERVED_FINANCE_REVIEW_REQUIRED");
 expect(result.body.accountingDraft.status).toBe("EXACT_DRAFT_FINANCE_REVIEW_REQUIRED");
 expect(result.body.accountingDraft.draft.roundingDifference).toBe("0.27");
 expect(result.body.accountingDraft.postingDate).toBe("2026-09-08");
 expect(result.body.accountingDraft.postingDateApprovedForExecution).toBe(false);
 expect(result.body.postingPeriodImpact.selectedDraftPostingDate).toBe("2026-09-08");
 expect(result.body.accountingDraft.executable).toBe(false);
 expect(result.body.financeReviewHandoff).toMatchObject({
   status:"DRAFT_READY_FOR_FINANCE_REVIEW",snapshotDigest:result.body.reviewFingerprint,
   duplicatePublicEntryId:33462,preservePublicEntryId:33443,
   reviewDecisionStatus:"NOT_VERIFIED",decisionRecordingEnabled:false,executionAllowed:false,
 });
 expect(result.body.reportingImpact.accounts).toContainEqual(expect.objectContaining({accountId:75590,intendedNet:300000,currentFilterAfterReversalNet:null}));
 expect(result.body.currentMembership).toEqual({id:80,start:"2026-12-11",end:"2027-01-11",status:"active"});
 expect(result.body.merchantSource).toBe("DEV_SANDBOX");
 expect(result.body.blockers).toContain("NOVEMBER_MERCHANT_SOURCE_NOT_CANONICAL");
 expect(result.body.blockers).toContain("PUBLIC_ENTRY_33462_REVERSAL_REQUIRED_PRESERVE_33443");
 expect(result.body.publicAccounting.exact).toBe(true);
 expect(result.body.publicAccounting.duplicateEntryId).toBe(33462);
 expect(result.body.publicAccounting.validAccountingEntryId).toBe(33443);
 expect(lastTransactionWasReadOnly).toBe(true);
 expect(queried).toBe(5);expect(writeAttempted).toBe(false);
 const after=await pool.query("SELECT period_start,period_end,status FROM sport_center.sport_membership_payments WHERE id=75");
 expect(after.rows).toEqual(before.rows);
 const journals=await pool.query("SELECT count(*)::integer AS count FROM sport_center.accounting_journals");
 expect(journals.rows[0].count).toBe(1);
},15000);
test("real HTTP denies non-finance role without querying PostgreSQL",async()=>{
 const r=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","admin");
 expect(r.status).toBe(403);expect(queried).toBe(0);
});
test("actual PostgreSQL row drift blocks preview and restores cleanly",async()=>{
 const normal=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","finance");
 await pool.query("UPDATE sport_center.sport_membership_payments SET period_start='2026-10-09' WHERE id=75");
 try{
  const changed=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","finance");
  expect(changed.status).toBe(200);
  expect(changed.body.sourceState).toBe("DRIFT_REVIEW_REQUIRED");
  expect(changed.body.correctionPreview).toBeNull();
  expect(changed.body.reviewFingerprint).not.toBe(normal.body.reviewFingerprint);
 }finally{
  await pool.query("UPDATE sport_center.sport_membership_payments SET period_start='2026-11-10' WHERE id=75");
 }
},15000);
test("issuer/acquirer fixture absent prevents November confirmation",async()=>{
 const r=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","super_admin");
 expect(r.status).toBe(200);expect(r.body.historicalBookingEnabled).toBe(false);
 expect(r.body.bankReceiptCreationAllowed).toBe(false);
 expect(r.body.blockers).toContain("NOVEMBER_ISSUER_ACQUIRER_PROVENANCE_REQUIRED");
 expect(writeAttempted).toBe(false);
});

test("actual PG detects changed posted BizPortal VAT entry and invalidates evidence digest",async()=>{
 const original=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
 await pool.query("UPDATE public.accounting_entry_lines SET credit=29729 WHERE entry_id=33462 AND account_id=49109");
 try{
  const changed=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
  expect(changed.status).toBe(200);
  expect(changed.body.blockers).toContain("PUBLIC_ACCOUNTING_POSTING_DRIFT");
  expect(changed.body.publicAccounting.exact).toBe(false);
  expect(changed.body.reviewFingerprint).not.toBe(original.body.reviewFingerprint);
  expect(changed.body.historicalBookingEnabled).toBe(false);
 }finally{
  await pool.query("UPDATE public.accounting_entry_lines SET credit=29730 WHERE entry_id=33462 AND account_id=49109");
 }
},15000);
test("actual PG protects valid #46 entry in shared journal 8194",async()=>{
 await pool.query("UPDATE public.accounting_entries SET is_reversed=true WHERE id=33443");
 try{
  const result=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
  expect(result.status).toBe(200);
  expect(result.body.blockers).toContain("PUBLIC_ACCOUNTING_POSTING_DRIFT");
  expect(result.body.publicAccounting.exact).toBe(false);
 }finally{
  await pool.query("UPDATE public.accounting_entries SET is_reversed=false WHERE id=33443");
 }
},15000);

test("current active renewal drift invalidates preview and v9 digest without writes",async()=>{
 const before=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
 await pool.query("UPDATE sport_center.sport_memberships SET status='expired' WHERE id=80");
 try{
  const changed=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
  expect(changed.status).toBe(200);expect(changed.body.sourceState).toBe("DRIFT_REVIEW_REQUIRED");
  expect(changed.body.correctionPreview).toBeNull();expect(changed.body.reviewFingerprint).not.toBe(before.body.reviewFingerprint);
  expect(changed.body.blockers).toContain("CURRENT_MEMBERSHIP_DRIFT_REVIEW_REQUIRED");
 }finally{await pool.query("UPDATE sport_center.sport_memberships SET status='active' WHERE id=80")}
});

test("actual PostgreSQL five period checks invalidate reviewed snapshot, including global lock",async()=>{
 const before=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
 expect(before.status).toBe(200);
 const cases=[
  ["public.financial_periods","INSERT INTO public.financial_periods VALUES (1,2026,9,true)"],
  ["public.accounting_period_locks","INSERT INTO public.accounting_period_locks VALUES (0,2026,9,'locked')"],
  ["public.financial_closings","INSERT INTO public.financial_closings VALUES (1,'2026-09','CLOSED')"],
  ["sport_center.accounting_period_locks","INSERT INTO sport_center.accounting_period_locks VALUES ('2026-09-08','2026-09-08',true)"],
  ["sport_center.bank_reconciliation_closing","INSERT INTO sport_center.bank_reconciliation_closing VALUES (NULL,2026,9,'closed')"],
 ];
 for(const [table,insert] of cases){
  await pool.query(insert);
  try {
   const changed=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
   expect(changed.status).toBe(200);expect(changed.body.postingPeriodImpact.status).toBe("PERIOD_CLOSURE_REVIEW_REQUIRED");
   expect(changed.body.postingPeriodImpact.closedOrBankReviewPeriods).toEqual(["2026-09"]);
   expect(changed.body.reviewFingerprint).not.toBe(before.body.reviewFingerprint);expect(changed.body.blockers).toContain("PERIOD_CLOSURE_REVIEW_REQUIRED");
   expect(changed.body.postingPeriodImpact.dateSelected).toBe(false);expect(changed.body.accountingDraft.postingDate).toBeNull();expect(writeAttempted).toBe(false);
   expect(changed.body.financeReviewHandoff).toMatchObject({status:"SOURCE_OR_PERIOD_HOLD",snapshotDigest:changed.body.reviewFingerprint,draftPostingDate:null,executionAllowed:false});
  }finally{await pool.query("DELETE FROM "+table)}
 }
},15000);

test("reported public tax and changed original internal line refuse draft and invalidate digest",async()=>{
 const before=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
 expect(before.body.accountingDraft.sourceExact).toBe(true);
 await pool.query("UPDATE public.gl_tax_lines SET is_reported=true WHERE id=3982");
 try {
  const r=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
  expect(r.status).toBe(200);expect(r.body.accountingDraft.status).toBe("TAX_SOURCE_OR_REPORTING_REVIEW_REQUIRED");
  expect(r.body.accountingDraft.draft).toBeNull();expect(r.body.accountingDraft.postingDate).toBeNull();expect(r.body.reviewFingerprint).not.toBe(before.body.reviewFingerprint);
  expect(r.body.financeReviewHandoff).toMatchObject({status:"SOURCE_OR_PERIOD_HOLD",snapshotDigest:r.body.reviewFingerprint,draftPostingDate:null,executionAllowed:false});
 }finally{await pool.query("UPDATE public.gl_tax_lines SET is_reported=false WHERE id=3982")}
 await pool.query("UPDATE sport_center.accounting_journal_lines SET amount=29730 WHERE id=3393");
 try{
  const r=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
  expect(r.status).toBe(200);expect(r.body.accountingDraft.status).toBe("ACCOUNTING_LINE_SOURCE_DRIFT");
  expect(r.body.accountingDraft.draft).toBeNull();expect(r.body.accountingDraft.postingDate).toBeNull();expect(r.body.reviewFingerprint).not.toBe(before.body.reviewFingerprint);
  expect(r.body.financeReviewHandoff).toMatchObject({status:"SOURCE_OR_PERIOD_HOLD",snapshotDigest:r.body.reviewFingerprint,draftPostingDate:null,executionAllowed:false});
  expect(writeAttempted).toBe(false);
 }finally{await pool.query("UPDATE sport_center.accounting_journal_lines SET amount=29729.73 WHERE id=3393")}
},15000);

test("DEV review request records a pending case only, with live-linked synthetic Owner and current digest",async()=>{
 const path="/memberships/80/historical-correction-review-request";
 const get=()=>request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
 const post=(digest:string,role="owner",user=9001)=>request(app).post(path).set("x-test-role",role).set("x-test-user",String(user)).send({snapshotDigest:digest});
 const snap=await get();
 expect(snap.status).toBe(200);
 expect(snap.body.financeReviewHandoff.status).toBe("DRAFT_READY_FOR_FINANCE_REVIEW");
 const digest=snap.body.reviewFingerprint;
 expect((await post(digest)).status).toBe(404);
 reviewRequestEnabled=true;
 expect((await post(digest,"finance")).status).toBe(403);
 expect((await post(digest,"super_admin")).status).toBe(403);
 expect((await post(digest,"owner",9999)).status).toBe(403);
 expect((await post("a".repeat(64))).status).toBe(409);
 expect((await request(app).post(path).set("x-test-role","owner").send({snapshotDigest:digest,approved:true})).status).toBe(400);
 expect((await pool.query("SELECT count(*)::int n FROM public.approval_requests")).rows[0].n).toBe(0);
 const snapshot=async()=>(await pool.query(`SELECT
  (SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM sport_center.sport_memberships m) member,
  (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM sport_center.sport_membership_payments p) history,
  (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM sport_center.sport_payments p) payments,
  (SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM sport_center.sport_bookings b) bookings,
  (SELECT jsonb_agg(to_jsonb(j) ORDER BY id) FROM sport_center.accounting_journals j) journals,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.accounting_entries e) entries,
  (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM sport_center.tax_transactions t) sc_tax,
  (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM public.gl_tax_lines t) public_tax,
  (SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM sport_center.bank_mutations b) bank`)).rows[0];
 const before=await snapshot();
 try {
  const results=await Promise.all([post(digest),post(digest)]);
  expect(results.filter(r=>r.status===201)).toHaveLength(1);
  expect(results.every(r=>[200,201,409].includes(r.status))).toBe(true);
  const persisted=await pool.query("SELECT * FROM public.approval_requests");
  expect(persisted.rows).toHaveLength(1);
  expect(persisted.rows[0]).toMatchObject({company_id:1,doc_id:80,status:"pending",doc_type:"bayu_historical_duplicate_review",
    requested_by:"qa-owner@example.invalid",approved_by:null,approved_at:null,decided_by:null,decided_at:null,
    metadata:{requestOnly:true,executionAllowed:false,snapshotDigest:digest,duplicateMembershipPaymentId:51,preserveMembershipPaymentIds:[36,46,138],novemberReceiptCreationAllowed:false}});
  const repeat=await post(digest);
  expect(repeat.status).toBe(200);
  expect(repeat.body).toMatchObject({status:"pending",reused:true,executionAllowed:false,ownerOtpVerified:false,reviewDecisionStatus:"NOT_VERIFIED"});
  expect(await snapshot()).toEqual(before);
  await pool.query("UPDATE sport_center.sport_membership_payments SET period_end='2027-01-12' WHERE id=138");
  try {expect((await post(digest)).status).toBe(409);}
  finally {await pool.query("UPDATE sport_center.sport_membership_payments SET period_end='2027-01-11' WHERE id=138");}
  // A generic workflow status change cannot be treated as a verified decision.
  await pool.query("UPDATE public.approval_requests SET approved_at=now()");
  expect((await post(digest)).status).toBe(409);
  await pool.query("UPDATE public.approval_requests SET approved_at=NULL,status='approved'");
  expect((await post(digest)).status).toBe(409);
  expect((await get()).body.financeReviewHandoff.reviewDecisionStatus).toBe("NOT_VERIFIED");
 }finally{await pool.query("DELETE FROM public.approval_requests");}
 expect(await snapshot()).toEqual(before);
},20000);

test("DEV Finance assessment is a separate non-posting decision with existing CST authority only",async()=>{
 const root="/memberships/80/historical-correction-";
 const get=()=>request(app).get(root+"preflight").set("x-test-role","owner");
 const owner=(digest:string)=>request(app).post(root+"review-request").set("x-test-role","owner").send({snapshotDigest:digest});
 const priorFlag=process.env.BAYU_FINANCE_ASSESSMENT_DEV_ENABLED;
 const priorRevision=process.env.SC_DEV_REVISION;
 const readiness=(role="owner",user=9001)=>request(app).get(root+"authorization-readiness")
   .set("x-test-role",role).set("x-test-user",String(user));

 const snap=await get();
 const digest=snap.body.reviewFingerprint;
 const payload={requestId:"1",snapshotDigest:digest,decision:"ACCEPT_ACCOUNTING_DRAFT",
   postingDate:"2026-09-08",reason:"QA only: reviewed draft values and period."};
 const assess=(body:any=payload,role="finance",user=9010)=>request(app).post(root+"finance-assessment")
   .set("x-test-role",role).set("x-test-user",String(user)).send(body);
 const financialState=async()=>(await pool.query(`SELECT
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.sport_memberships x) member,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.sport_membership_payments x) membership_payments,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.sport_bookings x) bookings,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.sport_payments x) payments,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.accounting_journals x) journals,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.sport_payments x) mirror,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.accounting_payments x) accounting_payments,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.accounting_entries x) accounting_entries,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.gl_tax_lines x) taxes,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.bank_mutations x) bank`)).rows[0];
 const before=await financialState();
 try {
  await pool.query(`INSERT INTO sport_center.users VALUES
    (9010,'qa-finance@example.invalid','finance','active'),(9011,'qa-other@example.invalid','finance','active'),
    (9012,'qa-unscoped@example.invalid','finance','active'),(9013,'qa-disabled@example.invalid','finance','active');
    INSERT INTO public.users VALUES
    (9010,'qa-finance@example.invalid','finance',NULL,true,'active',1),
    (9011,'qa-other@example.invalid','finance',NULL,true,'active',4),
    (9012,'qa-unscoped@example.invalid','finance',NULL,true,'active',NULL),
    (9013,'qa-disabled@example.invalid','finance',NULL,false,'active',1)`);
  delete process.env.BAYU_FINANCE_ASSESSMENT_DEV_ENABLED;
  reviewRequestEnabled=true;
  expect((await assess()).status).toBe(404);
  process.env.BAYU_FINANCE_ASSESSMENT_DEV_ENABLED="true";
  process.env.SC_DEV_REVISION="b".repeat(40);
  expect((await readiness("finance",9010)).status).toBe(403);
  expect((await readiness("owner",9999)).status).toBe(403);
  expect((await readiness()).body).toMatchObject({status:"ASSESSMENT_MISSING_OR_AMBIGUOUS",otpIssuanceAllowed:false,executionAllowed:false});

  expect((await assess()).status).toBe(409);
  expect((await assess(payload,"owner",9001)).status).toBe(403);
  expect((await assess(payload,"finance",9011)).status).toBe(403);
  expect((await assess(payload,"finance",9012)).status).toBe(403);
  expect((await assess(payload,"finance",9013)).status).toBe(403);
  const opened=await owner(digest);
  expect(opened.status).toBe(201);
  payload.requestId=opened.body.requestId;
  // A requester cannot assess their own request by changing session/DB role.
  await pool.query("UPDATE sport_center.users SET role='finance' WHERE id=9001; UPDATE public.users SET role='finance',system_role=NULL,company_id=1 WHERE id=9002");
  try {expect((await assess(payload,"finance",9001)).status).toBe(409);}
  finally{await pool.query("UPDATE sport_center.users SET role='owner' WHERE id=9001; UPDATE public.users SET role='super_admin',system_role='super_admin',company_id=NULL WHERE id=9002")}
  // Existing explicit company scope is recognized, but source drift is still denied.
  await pool.query("INSERT INTO public.user_allowed_companies VALUES('9012',1)");
  try {expect((await assess({...payload,snapshotDigest:"a".repeat(64)},"finance",9012)).status).toBe(409);}
  finally{await pool.query("DELETE FROM public.user_allowed_companies WHERE user_id='9012'")}

  expect((await assess({...payload,postingDate:"2026-10-05"})).status).toBe(400);
  expect((await assess({...payload,snapshotDigest:"a".repeat(64)})).status).toBe(409);
  expect((await assess({...payload,executionAllowed:true})).status).toBe(400);
  await pool.query("UPDATE sport_center.sport_membership_payments SET period_end='2027-01-12' WHERE id=138");
  try {expect((await assess()).status).toBe(409);}
  finally{await pool.query("UPDATE sport_center.sport_membership_payments SET period_end='2027-01-11' WHERE id=138")}
  const results=await Promise.all([assess(),assess()]);
  expect(results.filter(r=>r.status===201)).toHaveLength(1);
  expect(results.filter(r=>r.status===409)).toHaveLength(1);
  const receipt=results.find(r=>r.status===201)!.body;
  expect(receipt).toMatchObject({status:"reviewed",reviewDecisionStatus:"ACCOUNTING_DRAFT_ASSESSED_ONLY",executionAllowed:false,financePostingAllowed:false,ownerOtpVerified:false});
  const rows=(await pool.query("SELECT * FROM public.approval_requests ORDER BY id")).rows;
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({status:"pending",approved_by:null,approved_at:null,decided_by:null,decided_at:null});
  expect(rows[1]).toMatchObject({status:"reviewed",approved_by:null,approved_at:null,decided_by:"qa-finance@example.invalid",
    metadata:{snapshotDigest:digest,requestId:payload.requestId,decision:"ACCEPT_ACCOUNTING_DRAFT",executionAllowed:false,postingAllowed:false,stillRequired:["AUTHORIZED_MIRROR_REVIEW_FINALIZATION","REPORT_PAIR_RECONCILIATION","OWNER_OTP"]}});
  expect((await assess()).status).toBe(409);
  expect((await get()).body.financeReviewHandoff.reviewDecisionStatus).toBe("NOT_VERIFIED");
  writeAttempted=false;
  const bound=await readiness();
  expect(bound.status).toBe(200);
  expect(bound.body).toMatchObject({status:"ACCOUNTING_DRAFT_BOUND_NO_RELEASE",decision:"NO_GO",readOnly:true,otpIssuanceAllowed:false,ownerOtpVerified:false,executionAllowed:false,financePostingAllowed:false});
  expect(bound.body.contextDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(writeAttempted).toBe(false);
  expect(lastTransactionWasReadOnly).toBe(true);
  expect((await readiness()).body.contextDigest).toBe(bound.body.contextDigest);
  process.env.SC_DEV_REVISION="c".repeat(40);
  expect((await readiness()).body.contextDigest).not.toBe(bound.body.contextDigest);
  process.env.SC_DEV_REVISION="b".repeat(40);
  await pool.query("UPDATE public.users SET is_active=false WHERE id=9010");
  try {expect((await readiness()).body).toMatchObject({status:"FINANCE_AUTHORITY_CHANGED",contextDigest:null,executionAllowed:false});}
  finally {await pool.query("UPDATE public.users SET is_active=true WHERE id=9010")}
  await pool.query("UPDATE public.approval_requests SET status='approved' WHERE doc_type='bayu_historical_duplicate_finance_assessment'");
  try {expect((await readiness()).body).toMatchObject({status:"ASSESSMENT_EVIDENCE_MISMATCH",contextDigest:null});}
  finally {await pool.query("UPDATE public.approval_requests SET status='reviewed' WHERE doc_type='bayu_historical_duplicate_finance_assessment'")}
  await pool.query("UPDATE public.approval_requests SET metadata=jsonb_set(metadata,'{decision}',to_jsonb($1::text)) WHERE doc_type='bayu_historical_duplicate_finance_assessment'",["REJECT_ACCOUNTING_DRAFT"]);
  try {expect((await readiness()).body).toMatchObject({status:"ACCOUNTING_DRAFT_REJECTED",contextDigest:null,otpIssuanceAllowed:false});}
  finally {await pool.query("UPDATE public.approval_requests SET metadata=jsonb_set(metadata,'{decision}',to_jsonb($1::text)) WHERE doc_type='bayu_historical_duplicate_finance_assessment'",["ACCEPT_ACCOUNTING_DRAFT"])}
  await pool.query("UPDATE sport_center.sport_membership_payments SET period_end='2027-01-12' WHERE id=138");
  try {expect((await readiness()).body).toMatchObject({status:"SOURCE_OR_PERIOD_HOLD",contextDigest:null});}
  finally {await pool.query("UPDATE sport_center.sport_membership_payments SET period_end='2027-01-11' WHERE id=138")}
  expect((await readiness()).body.contextDigest).toBe(bound.body.contextDigest);
  expect(await financialState()).toEqual(before);
 }finally{
  if(priorRevision===undefined)delete process.env.SC_DEV_REVISION;
  else process.env.SC_DEV_REVISION=priorRevision;
  if(priorFlag===undefined)delete process.env.BAYU_FINANCE_ASSESSMENT_DEV_ENABLED;
  else process.env.BAYU_FINANCE_ASSESSMENT_DEV_ENABLED=priorFlag;
  await pool.query("DELETE FROM public.approval_requests; DELETE FROM sport_center.users WHERE id BETWEEN 9010 AND 9013; DELETE FROM public.users WHERE id BETWEEN 9010 AND 9013");
 }
 expect(await financialState()).toEqual(before);
},25000);

test("DEV case delegation proposal preserves existing Admin role and grants no authority before Owner OTP",async()=>{
 const root="/memberships/80/historical-correction-";
 const get=()=>request(app).get(root+"preflight").set("x-test-role","owner");
 const owner=(digest:string)=>request(app).post(root+"review-request").set("x-test-role","admin").set("x-test-user","9001").send({snapshotDigest:digest});
 const snap=await get();
 const digest=snap.body.reviewFingerprint;
 const keys=["BAYU_FINANCE_DELEGATION_DEV_ENABLED","BAYU_FINANCE_DELEGATE_EMAIL_DEV","SC_DEV_REVISION","BAYU_FINANCE_ASSESSMENT_DEV_ENABLED","SESSION_SECRET"];
 const saved=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 const body={requestId:"1",snapshotDigest:digest};
 const propose=(payload:any=body,role="admin",user=9001)=>request(app).post(root+"delegation-proposal")
    .set("x-test-role",role).set("x-test-user",String(user)).send(payload);
 const identities=async()=>(await pool.query(`SELECT
   (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM sport_center.users s) sc,
   (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.users p) global,
   (SELECT jsonb_agg(to_jsonb(c) ORDER BY user_id,company_id) FROM public.user_allowed_companies c) companies,
   (SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM sport_center.sport_membership_payments m) payments,
   (SELECT jsonb_agg(to_jsonb(j) ORDER BY id) FROM sport_center.accounting_journals j) journals,
   (SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.accounting_entries e) entries`)).rows[0];
 try{
  await pool.query(`INSERT INTO sport_center.users VALUES(9020,'qa-delegate@example.invalid','admin','active');
    INSERT INTO public.users VALUES(9020,'qa-delegate@example.invalid','admin',NULL,true,'active',NULL);
    UPDATE sport_center.users SET role='admin' WHERE id=9001`);
  const before=await identities();
  reviewRequestEnabled=true;
  // The SC-local admin who is the linked global Owner is admitted only on
  // these DEV case routes. The ordinary admin is still denied.
  expect((await request(app).get(root+"preflight").set("x-test-role","admin").set("x-test-user","9001")).status).toBe(200);
  expect((await request(app).get(root+"preflight").set("x-test-role","admin").set("x-test-user","9020")).status).toBe(403);
  expect((await request(app).post(root+"review-request").set("x-test-role","admin").set("x-test-user","9020").send({snapshotDigest:digest})).status).toBe(403);
  delete process.env.BAYU_FINANCE_DELEGATION_DEV_ENABLED;
  expect((await propose()).status).toBe(404);
  process.env.BAYU_FINANCE_DELEGATION_DEV_ENABLED="true";
  process.env.SC_DEV_REVISION="c".repeat(40);
  delete process.env.BAYU_FINANCE_DELEGATE_EMAIL_DEV;
  expect((await propose()).status).toBe(503);
  process.env.BAYU_FINANCE_DELEGATE_EMAIL_DEV="qa-delegate@example.invalid";
  expect((await propose(body,"admin",9020)).status).toBe(403);
  expect((await propose(body,"owner",9999)).status).toBe(403);
  expect((await propose({...body,email:"another@example.invalid"})).status).toBe(400);
  expect((await propose()).status).toBe(409);
  const opened=await owner(digest);
  expect(opened.status).toBe(201);
  body.requestId=opened.body.requestId;
  expect((await propose({...body,snapshotDigest:"a".repeat(64)})).status).toBe(409);
  process.env.BAYU_FINANCE_DELEGATE_EMAIL_DEV="qa-owner@example.invalid";
  expect((await propose()).status).toBe(403);
  process.env.BAYU_FINANCE_DELEGATE_EMAIL_DEV="qa-delegate@example.invalid";
  await pool.query("UPDATE public.users SET company_id=4 WHERE id=9020");
  try{expect((await propose()).status).toBe(409)}
  finally{await pool.query("UPDATE public.users SET company_id=NULL WHERE id=9020")}
  const concurrent=await Promise.all([propose(),propose()]);
  expect(concurrent.filter(r=>r.status===201)).toHaveLength(1);
  expect(concurrent.every(r=>[200,201,409].includes(r.status))).toBe(true);
  const proposal=concurrent.find(r=>r.status===201)!.body;
  expect(proposal).toMatchObject({status:"pending",grantActive:false,ownerOtpVerified:false,otpIssuanceAllowed:false,executionAllowed:false,financePostingAllowed:false,scope:"DEV_CASE_80_ONLY"});
  const row=(await pool.query("SELECT * FROM public.approval_requests WHERE doc_type='bayu_historical_finance_delegation_proposal'")).rows;
  expect(row).toHaveLength(1);
  expect(row[0]).toMatchObject({status:"pending",approved_by:null,approved_at:null,decided_by:null,decided_at:null,
    metadata:{proposalOnly:true,grantActive:false,delegateSportCenterId:"9020",delegateGlobalId:"9020",
      requestId:body.requestId,snapshotDigest:digest,contextDigest:proposal.contextDigest,maxGrantSeconds:1800,ownerOtpVerified:false}});
  expect(row[0].metadata.ownerOtpPurpose).toBe("sc-bayu-80-finance-delegation-v1:"+proposal.contextDigest);
  expect((await propose()).body).toMatchObject({reused:true,grantActive:false});
  process.env.BAYU_FINANCE_ASSESSMENT_DEV_ENABLED="true";
  const denied=await request(app).post(root+"finance-assessment").set("x-test-role","admin").set("x-test-user","9020")
    .send({requestId:body.requestId,snapshotDigest:digest,decision:"ACCEPT_ACCOUNTING_DRAFT",postingDate:"2026-09-08",reason:"QA no grant issued."});
  expect(denied.status).toBe(403);
  expect(await identities()).toEqual(before);
  expect((await pool.query("SELECT count(*)::int n FROM public.approval_requests WHERE status='approved'")).rows[0].n).toBe(0);
  // Synthetic signed receipt models the separately exercised Owner OTP route.
  // This fixture is isolated PostgreSQL only; no real grant is written here.
  process.env.SESSION_SECRET="bayu-isolated-qa-session-secret-long-enough-000000";
  const otp=(await pool.query(`INSERT INTO public.bizportal_email_otp_codes(email,purpose,code_hash,verified_at)
    VALUES('qa-owner@example.invalid',$1,NULL,clock_timestamp()) RETURNING id::text,
    to_char(verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS verified_at,
    to_char((verified_at+interval '30 minutes') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at`,
    [row[0].metadata.ownerOtpPurpose])).rows[0];
  const grantMeta={purpose:"sc-bayu-80-finance-delegation-grant-v1",proposalId:proposal.proposalId,requestId:body.requestId,
    contextDigest:proposal.contextDigest,snapshotDigest:digest,revision:process.env.SC_DEV_REVISION,
    delegateSportCenterId:"9020",delegateGlobalId:"9020",scope:"DEV_CASE_80_ONLY",permission:"ACCOUNTING_DRAFT_ASSESSMENT_ONLY",
    otpEvidenceId:otp.id,otpPurpose:row[0].metadata.ownerOtpPurpose,verifiedAt:otp.verified_at,expiresAt:otp.expires_at,
    grantActive:true,ownerOtpVerified:true,financePostingAllowed:false,executionAllowed:false};
  const signed={...grantMeta,proofSignature:bayuDelegationProof(grantMeta,"qa-owner@example.invalid")};
  const grantId=String((await pool.query(`INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,
    approved_by,approved_at,approver_role,approval_type,metadata,decided_by,decided_at)
    VALUES(1,'sport_center','bayu_historical_finance_delegation_grant',80,'QA','qa-owner@example.invalid','approved','qa-owner@example.invalid',$1::timestamptz,
    'owner','signed_email_otp',$2::jsonb,'qa-owner@example.invalid',$1::timestamptz) RETURNING id`,[otp.verified_at,JSON.stringify(signed)])).rows[0].id);
  const assess=()=>request(app).post(root+"finance-assessment").set("x-test-role","admin").set("x-test-user","9020")
    .send({requestId:body.requestId,snapshotDigest:digest,decision:"ACCEPT_ACCOUNTING_DRAFT",postingDate:"2026-09-08",reason:"QA signed case-specific review."});
  await pool.query("UPDATE public.approval_requests SET metadata=jsonb_set(metadata,'{proofSignature}',to_jsonb($1::text)) WHERE id=$2",["a".repeat(64),grantId]);
  try{expect((await assess()).status).toBe(403)}
  finally{await pool.query("UPDATE public.approval_requests SET metadata=$1::jsonb WHERE id=$2",[JSON.stringify(signed),grantId])}
  // Even a correctly signed grant may not confer new authority after 30 minutes.
  const expired=(await pool.query(`UPDATE public.bizportal_email_otp_codes SET verified_at=clock_timestamp()-interval '31 minutes' WHERE id=$1 RETURNING
    to_char(verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
    to_char((verified_at+interval '30 minutes') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires`,[otp.id])).rows[0];
  const expiredMeta={...grantMeta,verifiedAt:expired.at,expiresAt:expired.expires};
  await pool.query("UPDATE public.approval_requests SET approved_at=$1::timestamptz,decided_at=$1::timestamptz,metadata=$2::jsonb WHERE id=$3",
    [expired.at,JSON.stringify({...expiredMeta,proofSignature:bayuDelegationProof(expiredMeta,"qa-owner@example.invalid")}),grantId]);
  try{expect((await assess()).status).toBe(403)}
  finally{
    await pool.query("UPDATE public.bizportal_email_otp_codes SET verified_at=$1::timestamptz WHERE id=$2",[otp.verified_at,otp.id]);
    await pool.query("UPDATE public.approval_requests SET approved_at=$1::timestamptz,decided_at=$1::timestamptz,metadata=$2::jsonb WHERE id=$3",[otp.verified_at,JSON.stringify(signed),grantId]);
  }
  const assessed=await assess();
  expect(assessed.status).toBe(201);
  expect(assessed.body).toMatchObject({status:"reviewed",executionAllowed:false,financePostingAllowed:false,ownerOtpVerified:false});
  const readiness=()=>request(app).get(root+"authorization-readiness").set("x-test-role","admin").set("x-test-user","9001");
  expect((await readiness()).body).toMatchObject({status:"ACCOUNTING_DRAFT_BOUND_NO_RELEASE",executionAllowed:false,otpIssuanceAllowed:false});
  expect((await assess()).status).toBe(409);
  await pool.query("UPDATE public.users SET is_active=false WHERE id=9020");
  try{expect((await readiness()).body).toMatchObject({status:"FINANCE_AUTHORITY_CHANGED",executionAllowed:false})}
  finally{await pool.query("UPDATE public.users SET is_active=true WHERE id=9020")}
  expect(await identities()).toEqual(before);
 }finally{
  for(const k of keys){if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];}
  await pool.query("DELETE FROM public.approval_requests; DELETE FROM public.bizportal_email_otp_codes; UPDATE sport_center.users SET role='owner' WHERE id=9001; DELETE FROM sport_center.users WHERE id=9020; DELETE FROM public.users WHERE id=9020");
 }
},25000);


test("DEV projection preview uses scoped source and actual trigger definitions; no v9 receipt or writes",async()=>{
 const path="/memberships/80/historical-correction-projection-review-preview";
 const get=(role="owner",user=9001,url=path)=>request(app).get(url).set("x-test-role",role).set("x-test-user",String(user));
 expect((await get()).status).toBe(404);expect(queried).toBe(0);
 reviewRequestEnabled=true;
 expect((await get()).status).toBe(404);expect(queried).toBe(0);
 projectionPreviewEnabled=true;
 expect((await get("finance")).status).toBe(403);expect(queried).toBe(0);
 expect((await get("owner",9001,path.replace("/80/","/81/"))).status).toBe(404);expect(queried).toBe(0);
 scopedSourceRead=true;
 expect((await get("owner",9999)).status).toBe(403);
 const sourceFunction=(file:URL,name:string)=>{
  const text=readFileSync(file,"utf8");const start=text.indexOf("CREATE OR REPLACE FUNCTION public."+name+"()");
  if(start<0)throw Error("QA_FUNCTION_NOT_FOUND");
  const open=text.indexOf("$function$",start),end=text.indexOf("$function$",open+10);
  if(open<0||end<0)throw Error("QA_FUNCTION_BODY_NOT_FOUND");return text.slice(start,end+10)+";";
 };
 const fixture=async()=>(await pool.query(`SELECT
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.fleet_ledger_entries x) fleet,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.accounting_entries x) headers,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.accounting_entry_lines x) lines,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.sport_memberships x) memberships,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.sport_membership_payments x) periods,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.sport_bookings x) bookings,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.sport_payments x) payments,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.accounting_journals x) sc_journals,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.accounting_journal_lines x) sc_lines,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.tax_transactions x) sc_tax,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.gl_tax_lines x) public_tax,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.accounting_payments x) public_payments,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.sport_payments x) public_mirrors,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.bank_mutations x) bank,
   (SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM sport_center.qris_email_transactions_dev x) qris,
   (SELECT count(*)::int FROM public.approval_requests) approvals,
   (SELECT count(*)::int FROM public.bizportal_email_otp_codes) otps`)).rows[0];
 const before=await fixture();
 try{
  const missing=await get();expect(missing.status).toBe(200);expect(missing.body.status).toBe("PROJECTION_CATALOG_REVIEW_REQUIRED");
  expect(missing.body.candidateDigest).toBeNull();
  // Catalog-only copies in the disposable fixture. These triggers are not
  // fired by the read-only route or by the Fleet witness edits below.
  await pool.query(sourceFunction(new URL("./fixtures/refundAccounting.fixture.sql",import.meta.url),"fn_sync_entry_line_to_ledger"));
  await pool.query(sourceFunction(new URL("../../../scripts/bayu-mirror-sync-captured.qa.sql",import.meta.url),"sync_sport_payment_to_accounting"));
  await pool.query(`CREATE TRIGGER trg_sync_entry_line_to_ledger AFTER INSERT ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION public.fn_sync_entry_line_to_ledger();
    CREATE TRIGGER trg_sync_sport_payment_to_accounting AFTER INSERT OR UPDATE ON public.sport_payments FOR EACH ROW EXECUTE FUNCTION public.sync_sport_payment_to_accounting()`);
  const exact=await get();expect(exact.status).toBe(200);
  expect(exact.body).toMatchObject({status:"PROJECTION_DRAFT_READY_FOR_INDEPENDENT_REVIEW_ONLY",version:"v10-candidate",decision:"NO_GO",readOnly:true,executionAllowed:false,ownerOtpIssuanceEnabled:false,financeDecisionVerified:false,postingDateApprovedForExecution:false});
  expect(exact.body.candidateDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(exact.body.candidateDigest).not.toBe(exact.body.parentSnapshotDigest);
  expect(lastTransactionWasReadOnly).toBe(true);
  expect(exact.body.draft.historicalFleetLines.find((l:any)=>l.credit==="300000.00").accountId).toBe(49098);
  expect(exact.body.draft.publicLines.find((l:any)=>l.credit==="300000.00").accountId).toBe(75590);
  expect(await fixture()).toEqual(before);
  const legacy=await request(app).get("/memberships/80/historical-correction-preflight").set("x-test-role","owner");
  expect(legacy.body.reviewFingerprint).toBe(exact.body.parentSnapshotDigest);
  const stale=await request(app).post("/memberships/80/historical-correction-review-request").set("x-test-role","owner").send({snapshotDigest:exact.body.candidateDigest});
  expect(stale.status).toBe(409);expect(stale.body.code).toBe("BAYU_REVIEW_SNAPSHOT_CHANGED");
  expect(await fixture()).toEqual(before);
  await pool.query("UPDATE public.fleet_ledger_entries SET id=99999 WHERE id=200");
  try {const changed=await get();expect(changed.body.candidateDigest).not.toBe(exact.body.candidateDigest);expect(changed.body.parentSnapshotDigest).toBe(exact.body.parentSnapshotDigest)}
  finally{await pool.query("UPDATE public.fleet_ledger_entries SET id=200 WHERE id=99999")}
  await pool.query("UPDATE public.fleet_ledger_entries SET is_voided=true WHERE id=200");
  try{const drift=await get();expect(drift.body.candidateDigest).toBeNull();expect(drift.body.status).toBe("HISTORICAL_FLEET_SOURCE_DRIFT")}
  finally{await pool.query("UPDATE public.fleet_ledger_entries SET is_voided=false WHERE id=200")}
  await pool.query("ALTER TABLE public.accounting_entry_lines DISABLE TRIGGER trg_sync_entry_line_to_ledger");
  try{expect((await get()).body.status).toBe("PROJECTION_CATALOG_REVIEW_REQUIRED")}
  finally{await pool.query("ALTER TABLE public.accounting_entry_lines ENABLE TRIGGER trg_sync_entry_line_to_ledger")}
  const grantColumns="id,company_id,account_id,debit,credit,source_type,source_id,source_ref,ledger_date,period,is_voided";
  await pool.query(`REVOKE SELECT (${grantColumns}) ON public.fleet_ledger_entries FROM bayu_source_read_qa`);
  try{const denied=await get();expect(denied.status).toBe(503);expect(denied.body.code).toBe("BAYU_PROJECTION_PREVIEW_UNAVAILABLE");expect(denied.body.candidateDigest).toBeUndefined()}
  finally{await pool.query(`GRANT SELECT (${grantColumns}) ON public.fleet_ledger_entries TO bayu_source_read_qa`)}
  expect(writeAttempted).toBe(false);expect(await fixture()).toEqual(before);
  // Exercise the same opt-in ingress predicate as devStaging.ts and actual
  // admin auth, not the test-role stub. All credentials here are synthetic.
  const stagedEnv:NodeJS.ProcessEnv={
    NODE_ENV:"development",APP_ENV:"development",HOST:"127.0.0.1",PORT:"3219",
    SUPABASE_DATABASE_URL_DEV:"postgresql://sc_booking_dev_737.xssrfshdrtdfupgqwfdw:fixture-only@aws-0-ap-southeast-2.pooler.supabase.com:5432/postgres",
    SUPABASE_URL_DEV:"https://xssrfshdrtdfupgqwfdw.supabase.co",SESSION_SECRET:"fixture-only",DB_POOL_MAX:"1",
    GYM_X904_DEVICE_SERIAL:"TDBD234200545",WA_DRY_RUN:"true",SC_DEV_REVISION:"cb461fb19d0f88ab601b1bc2d528200f80a54b89",
    BAYU_FINANCE_REVIEW_REQUEST_DEV_ENABLED:"true",BAYU_PROJECTION_REVIEW_PREVIEW_DEV_ENABLED:"true",
    BAYU_PROJECTION_REVIEW_PREVIEW_INGRESS_DEV_ENABLED:"false",
    BAYU_REVIEW_DATABASE_URL_DEV:"postgresql://sc_bayu_review_login_dev:fixture-only@db.xssrfshdrtdfupgqwfdw.supabase.co:5432/postgres",
    ...Object.fromEntries(DEV_DISABLED_FLAGS.map(k=>[k,"false"]))
  };
  const staged=express();
  staged.use((req:any,res,next)=>{
    req.log={error:()=>{}};
    if(!isAllowedDevStagingRequest(req.method,req.originalUrl,stagedEnv)){res.status(403).json({code:"DEV_STAGING_OPERATION_DISABLED"});return;}
    next();
  });
  staged.use("/api",routeForStagedPreview);
  const url="/api"+path;
  useActualAuth=true;
  const ownerToken=fixtureAuth.createToken(9001,"owner");
  const signed=()=>request(staged).get(url).set("Authorization","Bearer "+ownerToken);
  expect((await signed()).body.code).toBe("DEV_STAGING_OPERATION_DISABLED");
  stagedEnv.BAYU_PROJECTION_REVIEW_PREVIEW_INGRESS_DEV_ENABLED="true";
  const noToken=await request(staged).get(url).set("x-test-role","owner");
  expect(noToken.status).toBe(401);
  expect((await request(staged).get(url).set("Authorization","Bearer invalid-fixture-token")).status).toBe(401);
  const signedResult=await signed();expect(signedResult.status).toBe(200);
  expect(signedResult.body.candidateDigest).toBe(exact.body.candidateDigest);
  expect(signedResult.body.executionAllowed).toBe(false);
  // Role demotion and disabled user invalidate the synthetic signed session.
  await pool.query("UPDATE sport_center.users SET account_status='inactive' WHERE id=9001");
  try{const disabled=await signed();expect([401,403]).toContain(disabled.status)}
  finally{await pool.query("UPDATE sport_center.users SET account_status='active' WHERE id=9001")}
  await pool.query("UPDATE sport_center.users SET role='admin' WHERE id=9001");
  try{const demoted=await signed();expect([401,403]).toContain(demoted.status)}
  finally{await pool.query("UPDATE sport_center.users SET role='owner' WHERE id=9001")}
  expect((await request(staged).post("/api/memberships/80/historical-correction-review-request").set("Authorization","Bearer "+ownerToken).send({snapshotDigest:exact.body.candidateDigest})).status).toBe(403);
  expect((await request(staged).post(url).set("Authorization","Bearer "+ownerToken)).status).toBe(403);
  expect((await request(staged).get(url+"?extra=yes").set("Authorization","Bearer "+ownerToken)).status).toBe(403);
  expect(await fixture()).toEqual(before);
  expect(writeAttempted).toBe(false);
  useActualAuth=false;
  console.log("PASS_BAYU_PREVIEW_STAGING_SIGNED_OWNER_FIXTURE_SAFE_ONLY");
  // v10 records are entirely separate from v9, and production/staging
  // ingress remains closed. Use only temporary disposable RLS permissions.
  const recordFlag=process.env.BAYU_PROJECTION_REVIEW_RECORD_DEV_ENABLED;
  const proposalEnvKeys=["BAYU_PROJECTION_DELEGATION_PROPOSAL_DEV_ENABLED","BAYU_FINANCE_DELEGATE_EMAIL_DEV","SC_DEV_REVISION"];
  const proposalEnv=Object.fromEntries(proposalEnvKeys.map(k=>[k,process.env[k]]));
  const recordProposal="/memberships/80/historical-correction-projection-review-delegation-proposal";

  const legacyAssessmentFlag=process.env.BAYU_FINANCE_ASSESSMENT_DEV_ENABLED;
  const recordReq="/memberships/80/historical-correction-projection-review-request",recordAssessment="/memberships/80/historical-correction-projection-review-assessment";
  const postRecord=(url:string,body:any,role="owner",id=9001)=>request(app).post(url).set("x-test-role",role).set("x-test-user",String(id)).send(body);
  const recordBody={candidateDigest:exact.body.candidateDigest};
  try {
   process.env.BAYU_PROJECTION_REVIEW_RECORD_DEV_ENABLED="false";
   expect((await postRecord(recordReq,recordBody)).status).toBe(404);
   process.env.BAYU_PROJECTION_REVIEW_RECORD_DEV_ENABLED="true";
   expect((await postRecord(recordReq,recordBody)).status).toBe(503); // current scoped fixture has no record access
   expect(await fixture()).toEqual(before);
   // Explicit QA-only source policy and record grants; no shared DEV change.
   await pool.query(`INSERT INTO sport_center.users VALUES(9030,'qa-projection-finance@example.invalid','finance','active'),(9032,'qa-projection-foreign@example.invalid','finance','active'),(9034,'qa-projection-delegate@example.invalid','admin','active');
     INSERT INTO public.users VALUES(9031,'qa-projection-finance@example.invalid','finance','finance',true,'active',1),(9033,'qa-projection-foreign@example.invalid','finance','finance',true,'active',2),(9035,'qa-projection-delegate@example.invalid','admin',NULL,true,'active',NULL);
     ALTER POLICY fixture_case_restrictive ON sport_center.users USING (id IN(9001,9030,9032,9034));
     ALTER POLICY fixture_case_restrictive ON public.users USING (id IN(9002,9031,9033,9035));
     CREATE SCHEMA bayu_case_private_dev;
     CREATE TABLE bayu_case_private_dev.principals(kind text PRIMARY KEY,email text,sc_id text,global_id text);
     INSERT INTO bayu_case_private_dev.principals VALUES('owner','qa-owner@example.invalid','9001','9002'),('reviewer','qa-projection-delegate@example.invalid','9034','9035');
     GRANT USAGE ON SCHEMA bayu_case_private_dev TO bayu_source_read_qa;
     GRANT SELECT(kind,email,sc_id,global_id) ON bayu_case_private_dev.principals TO bayu_source_read_qa;
     GRANT SELECT(user_id,company_id) ON public.user_allowed_companies TO bayu_source_read_qa;
     ALTER TABLE public.approval_requests ENABLE ROW LEVEL SECURITY;
     GRANT SELECT,INSERT ON public.approval_requests TO bayu_source_read_qa;
     GRANT USAGE ON SEQUENCE public.approval_requests_id_seq TO bayu_source_read_qa;
     CREATE POLICY qa_v10_read ON public.approval_requests FOR SELECT TO bayu_source_read_qa USING (company_id=1 AND module='sport_center' AND doc_id=80 AND doc_type IN ('bayu_projection_review_request_v10','bayu_projection_finance_assessment_v10','bayu_projection_delegation_proposal_v10'));
     CREATE POLICY qa_v10_insert ON public.approval_requests FOR INSERT TO bayu_source_read_qa WITH CHECK (company_id=1 AND module='sport_center' AND doc_id=80 AND doc_type=approval_type AND approved_by IS NULL AND approved_at IS NULL AND metadata->>'version'='v10-candidate' AND metadata->>'executionAllowed'='false' AND metadata->>'ownerOtpVerified'='false' AND metadata->>'financePostingAllowed'='false' AND ((doc_type='bayu_projection_review_request_v10' AND approver_role='finance_approver' AND status='pending' AND decided_by IS NULL AND decided_at IS NULL) OR (doc_type='bayu_projection_finance_assessment_v10' AND approver_role='finance_approver' AND status='reviewed' AND decided_by IS NOT NULL AND decided_at IS NOT NULL) OR (doc_type='bayu_projection_delegation_proposal_v10' AND approver_role='owner' AND status='pending' AND decided_by IS NULL AND decided_at IS NULL AND metadata->>'proposalOnly'='true' AND metadata->>'grantActive'='false' AND metadata->>'otpIssuanceAllowed'='false' AND metadata->>'ownerOtpIssuanceEnabled'='false' AND metadata->>'delegateSportCenterId'='9034' AND metadata->>'delegateGlobalId'='9035' AND metadata->>'purpose'='sc-bayu-80-projection-delegation-proposal-v10')));`);
   expect((await postRecord(recordReq,recordBody,"finance",9030)).status).toBe(403);
   expect((await postRecord(recordReq,recordBody,"owner",9999)).status).toBe(403);
   expect((await postRecord(recordReq,{candidateDigest:exact.body.parentSnapshotDigest})).status).toBe(409);
   expect((await postRecord(recordReq,{...recordBody,executionAllowed:true})).status).toBe(400);
   expect((await postRecord(recordReq.replace('/80/','/81/'),recordBody)).status).toBe(404);
   const signedRecord=(url:string,body:any,token:string)=>request(app).post(url).set("Authorization","Bearer "+token).send(body);
   useActualAuth=true;
   expect((await postRecord(recordReq,recordBody)).status).toBe(401); // forged role without a signed fixture session
   const submitted=await Promise.all([signedRecord(recordReq,recordBody,ownerToken),signedRecord(recordReq,recordBody,ownerToken)]);
   useActualAuth=false;
   expect(submitted.filter(x=>x.status===201)).toHaveLength(1);
   expect(submitted.every(x=>[200,201,409].includes(x.status))).toBe(true);
   const created=submitted.find(x=>x.status===201)!;
   expect(created.body).toMatchObject({status:"pending",version:"v10-candidate",reviewDecisionStatus:"NOT_VERIFIED",executionAllowed:false,financePostingAllowed:false,ownerOtpVerified:false});
   const responseBinding={caseId:"SC-BAYU-80-20261214",version:"v10-candidate",requestId:created.body.requestId,candidateDigest:exact.body.candidateDigest,parentSnapshotDigest:exact.body.parentSnapshotDigest};
   expect(created.body).toMatchObject(responseBinding);
   const reused=await postRecord(recordReq,recordBody);expect(reused.status).toBe(200);expect(reused.body).toMatchObject(responseBinding);
   const proposalBody={...recordBody,requestId:created.body.requestId};
   process.env.BAYU_PROJECTION_DELEGATION_PROPOSAL_DEV_ENABLED="false";
   expect((await postRecord(recordProposal,proposalBody)).status).toBe(404);
   process.env.BAYU_PROJECTION_DELEGATION_PROPOSAL_DEV_ENABLED="true";
   process.env.SC_DEV_REVISION="a".repeat(40);
   process.env.BAYU_FINANCE_DELEGATE_EMAIL_DEV="qa-owner@example.invalid";
   expect((await postRecord(recordProposal,proposalBody)).status).toBe(403);
   process.env.BAYU_FINANCE_DELEGATE_EMAIL_DEV="qa-other@example.invalid";
   expect((await postRecord(recordProposal,proposalBody)).status).toBe(409);
   process.env.BAYU_FINANCE_DELEGATE_EMAIL_DEV="qa-projection-delegate@example.invalid";
   expect((await postRecord(recordProposal,{...proposalBody,delegateEmail:"qa-other@example.invalid"})).status).toBe(400);
   expect((await postRecord(recordProposal,{...proposalBody,candidateDigest:exact.body.parentSnapshotDigest})).status).toBe(409);
   expect((await postRecord(recordProposal,{...proposalBody,requestId:"99999"})).status).toBe(409);
   expect((await postRecord(recordProposal,proposalBody,"admin",9034)).status).toBe(403);
   await pool.query("UPDATE public.users SET is_active=false WHERE id=9035");
   try{expect((await postRecord(recordProposal,proposalBody)).status).toBe(409)}finally{await pool.query("UPDATE public.users SET is_active=true WHERE id=9035")}
   await pool.query("UPDATE bayu_case_private_dev.principals SET global_id='9033' WHERE kind='reviewer'");
   try{expect((await postRecord(recordProposal,proposalBody)).status).toBe(409)}finally{await pool.query("UPDATE bayu_case_private_dev.principals SET global_id='9035' WHERE kind='reviewer'")}
   useActualAuth=true;
   const proposals=await Promise.all([signedRecord(recordProposal,proposalBody,ownerToken),signedRecord(recordProposal,proposalBody,ownerToken)]);
   useActualAuth=false;
   expect(proposals.filter(x=>x.status===201)).toHaveLength(1);expect(proposals.every(x=>[200,201,409].includes(x.status))).toBe(true);
   const proposed=proposals.find(x=>x.status===201)!;
   expect(proposed.body).toMatchObject({status:"pending",version:"v10-candidate",permission:"PROJECTION_DRAFT_ASSESSMENT_ONLY",grantActive:false,otpIssuanceAllowed:false,ownerOtpVerified:false,executionAllowed:false,financePostingAllowed:false});
   expect(proposed.body).toMatchObject(responseBinding);
   expect(proposed.body.contextDigest).toMatch(/^[a-f0-9]{64}$/);
   const proposalReused=await postRecord(recordProposal,proposalBody);expect(proposalReused.status).toBe(200);expect(proposalReused.body.proposalId).toBe(proposed.body.proposalId);expect(proposalReused.body).toMatchObject(responseBinding);
   process.env.SC_DEV_REVISION="b".repeat(40);
   try{expect((await postRecord(recordProposal,proposalBody)).status).toBe(409)}finally{process.env.SC_DEV_REVISION="a".repeat(40)}
   const assessment={...recordBody,requestId:created.body.requestId,decision:"ACCEPT_PROJECTION_DRAFT_FOR_REVIEW",postingDate:"2026-09-08",reason:"Synthetic Finance draft review only"};
   expect((await postRecord(recordAssessment,assessment,"admin",9034)).status).toBe(403); // a proposal never grants Finance authority

   expect((await postRecord(recordAssessment,assessment)).status).toBe(403);
   expect((await postRecord(recordAssessment,assessment,"finance",9032)).status).toBe(403);
   expect((await postRecord(recordAssessment,{...assessment,decision:[assessment.decision]},"finance",9030)).status).toBe(400);
   expect((await postRecord(recordAssessment,{...assessment,candidateDigest:exact.body.parentSnapshotDigest},"finance",9030)).status).toBe(409);
   expect((await postRecord(recordAssessment,{...assessment,requestId:"99999"},"finance",9030)).status).toBe(409);
   expect((await postRecord(recordAssessment,{...assessment,postingDate:"2026-10-05"},"finance",9030)).status).toBe(400);
   await pool.query("UPDATE public.fleet_ledger_entries SET id=99999 WHERE id=200");
   try{expect((await postRecord(recordAssessment,assessment,"finance",9030)).status).toBe(409)}
   finally{await pool.query("UPDATE public.fleet_ledger_entries SET id=200 WHERE id=99999")}
   // Mutated generic approval must not be treated as a versioned pending request.
   await pool.query("UPDATE public.approval_requests SET status='approved' WHERE id=$1",[created.body.requestId]);
   try{expect((await postRecord(recordAssessment,assessment,"finance",9030)).status).toBe(409)}
   finally{await pool.query("UPDATE public.approval_requests SET status='pending' WHERE id=$1",[created.body.requestId])}
   const financeToken=fixtureAuth.createToken(9030,"finance");
   useActualAuth=true;
   const assessed=await signedRecord(recordAssessment,assessment,financeToken);expect(assessed.status).toBe(201);
   useActualAuth=false;
   expect(assessed.body).toMatchObject({status:"reviewed",reviewDecisionStatus:"PROJECTION_DRAFT_ASSESSED_ONLY",executionAllowed:false,financePostingAllowed:false,ownerOtpVerified:false,ownerOtpIssuanceEnabled:false});
   expect(assessed.body).toMatchObject({...responseBinding,decision:"ACCEPT_PROJECTION_DRAFT_FOR_REVIEW"});
   expect((await postRecord(recordAssessment,assessment,"finance",9030)).status).toBe(409);
   const records=(await pool.query("SELECT doc_type,status,approved_by,approved_at,decided_by,metadata FROM public.approval_requests ORDER BY id")).rows;
   expect(records).toHaveLength(3);expect(records.map(x=>x.doc_type)).toEqual(["bayu_projection_review_request_v10","bayu_projection_delegation_proposal_v10","bayu_projection_finance_assessment_v10"]);
   expect(records.every(x=>x.approved_by===null&&x.approved_at===null&&x.metadata.executionAllowed===false&&x.metadata.ownerOtpVerified===false)).toBe(true);
   expect(records[0].decided_by).toBeNull();expect(records[1].decided_by).toBeNull();expect(records[1].metadata.grantActive).toBe(false);expect(records[2].decided_by).toBe("qa-projection-finance@example.invalid");
   process.env.BAYU_FINANCE_ASSESSMENT_DEV_ENABLED="true";
   const legacyReadiness=await request(app).get("/memberships/80/historical-correction-authorization-readiness").set("x-test-role","owner");
   expect(legacyReadiness.status).toBe(200);
   expect(legacyReadiness.body).toMatchObject({status:"ASSESSMENT_MISSING_OR_AMBIGUOUS",decision:"NO_GO",contextDigest:null,executionAllowed:false,otpIssuanceAllowed:false});
   const now=await fixture();expect({...now,approvals:before.approvals}).toEqual(before);
   stagedEnv.BAYU_PROJECTION_REVIEW_RECORD_DEV_ENABLED="true";
   stagedEnv.BAYU_PROJECTION_DELEGATION_PROPOSAL_DEV_ENABLED="true";
   for(const path of [recordReq,recordAssessment,recordProposal])expect((await request(staged).post("/api"+path).set("Authorization","Bearer "+ownerToken).send(recordBody)).status).toBe(403);
   console.log("PASS_BAYU_V10_PENDING_AND_DISTINCT_FINANCE_ASSESSMENT_FIXTURE_ONLY");
   console.log("PASS_BAYU_V10_INERT_DELEGATION_PROPOSAL_FIXED_LINKED_PRINCIPALS_ONLY");
  } finally {
   useActualAuth=false;
   if(recordFlag===undefined)delete process.env.BAYU_PROJECTION_REVIEW_RECORD_DEV_ENABLED;else process.env.BAYU_PROJECTION_REVIEW_RECORD_DEV_ENABLED=recordFlag;
   if(legacyAssessmentFlag===undefined)delete process.env.BAYU_FINANCE_ASSESSMENT_DEV_ENABLED;else process.env.BAYU_FINANCE_ASSESSMENT_DEV_ENABLED=legacyAssessmentFlag;
   for(const key of proposalEnvKeys){if(proposalEnv[key]===undefined)delete process.env[key];else process.env[key]=proposalEnv[key];}
   await pool.query(`DELETE FROM public.approval_requests; DROP POLICY IF EXISTS qa_v10_read ON public.approval_requests; DROP POLICY IF EXISTS qa_v10_insert ON public.approval_requests;
      REVOKE SELECT,INSERT ON public.approval_requests FROM bayu_source_read_qa; REVOKE USAGE ON SEQUENCE public.approval_requests_id_seq FROM bayu_source_read_qa;
      REVOKE SELECT(user_id,company_id) ON public.user_allowed_companies FROM bayu_source_read_qa; ALTER TABLE public.approval_requests DISABLE ROW LEVEL SECURITY;
      ALTER POLICY fixture_case_restrictive ON sport_center.users USING (id=9001); ALTER POLICY fixture_case_restrictive ON public.users USING (id=9002);
      DELETE FROM sport_center.users WHERE id IN(9030,9032,9034); DELETE FROM public.users WHERE id IN(9031,9033,9035); DROP SCHEMA IF EXISTS bayu_case_private_dev CASCADE`);
   expect(await fixture()).toEqual(before);
  }

  console.log("PASS_BAYU_PROJECTION_PREVIEW_ACTUAL_HTTP_SCOPED_REVIEW_ONLY");
 }finally{
  useActualAuth=false;scopedSourceRead=false;
  await pool.query(`DROP TRIGGER IF EXISTS trg_sync_entry_line_to_ledger ON public.accounting_entry_lines;
    DROP TRIGGER IF EXISTS trg_sync_sport_payment_to_accounting ON public.sport_payments;
    DROP FUNCTION IF EXISTS public.fn_sync_entry_line_to_ledger(); DROP FUNCTION IF EXISTS public.sync_sport_payment_to_accounting()`);
 }
},50000);

// Source route test: synthetic by default; explicitly supplied minimized evidence optionally, actual
// application admin middleware, synthetic fixture identity, no real Owner token.
// Never an activated runtime, alternate login method, grant or deployment.
const legacyCapturePath=process.env.BAYU_LEGACY_REAL_SOURCE_QA_CAPTURE;
test("legacy route candidate: isolated actual HTTP middleware and scoped evidence",async()=>{
 if(legacyCapturePath){
 const {createHash}=await import("node:crypto");
 const raw=readFileSync(legacyCapturePath);
 expect(createHash("sha256").update(raw).digest("hex")).toBe("571da3e329512514661616293e35696d6168a5684261066eb97820f6a74324b7");
 const captured=JSON.parse(raw.toString("utf8"));
 expect(captured.source.prod_marker).toBe(true);
 expect(captured.source.case_id).toBe(80);
 const data=captured.source.data;
 expect(data.membership_payments).toHaveLength(5);
 expect(data.public_lines).toHaveLength(6);
 expect(data.public_lines.every((r:any)=>r.company_id===null)).toBe(true);
 // Imports are confined to the earlier localhost-only disposable test guard.
 const loadClient=await pool.connect();
 try{
  await loadClient.query("BEGIN");
  await loadClient.query("DELETE FROM public.fleet_ledger_entries; DELETE FROM public.accounting_entry_lines; DELETE FROM public.accounting_entries");
  await loadClient.query(`INSERT INTO public.accounting_entries(id,company_id,journal_id,source_id,source,status,date,entry_number,previous_entry_id,void_entry_id,is_reversed,is_voided,voided_at,total_debit,total_credit)
    SELECT id,company_id,journal_id,source_id,source,status,date,entry_number,previous_entry_id,void_entry_id,is_reversed,is_voided,voided_at,total_debit,total_credit
    FROM jsonb_to_recordset($1::jsonb) e(id int,company_id int,journal_id int,source_id int,source text,status text,date date,entry_number text,previous_entry_id int,void_entry_id int,is_reversed boolean,is_voided boolean,voided_at timestamptz,total_debit numeric,total_credit numeric)`,[JSON.stringify(data.entries)]);
  await loadClient.query(`INSERT INTO public.accounting_entry_lines(id,entry_id,company_id,account_id,debit,credit)
    SELECT id,entry_id,company_id,account_id,debit,credit FROM jsonb_to_recordset($1::jsonb) l(id int,entry_id int,company_id int,account_id int,debit numeric,credit numeric)`,[JSON.stringify(data.public_lines)]);
  await loadClient.query(`INSERT INTO public.fleet_ledger_entries(id,company_id,source_id,source_type,source_ref,account_id,debit,credit,ledger_date,period,is_voided)
    SELECT id,company_id,source_id,source_type,source_ref,account_id,debit,credit,ledger_date,period,is_voided FROM jsonb_to_recordset($1::jsonb) f(id bigint,company_id int,source_id int,source_type text,source_ref text,account_id int,debit numeric,credit numeric,ledger_date date,period text,is_voided boolean)`,[JSON.stringify(data.fleet_lines)]);
  await loadClient.query("COMMIT");
 }catch(e){await loadClient.query("ROLLBACK");throw e}finally{loadClient.release()}
 }else{
   // The normal CI fixture mirrors the audited shape without any private capture.
   await pool.query("UPDATE public.accounting_entry_lines SET company_id=NULL WHERE entry_id IN (33443,33462)");
 }
 const state=async()=> (await pool.query(`SELECT jsonb_build_object(
   'entries',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.accounting_entries e),
   'lines',(SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM public.accounting_entry_lines l),
   'fleet',(SELECT jsonb_agg(to_jsonb(f) ORDER BY id) FROM public.fleet_ledger_entries f),
   'payments',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM sport_center.sport_payments p),
   'memberships',(SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM sport_center.sport_membership_payments m),
   'approvals',(SELECT count(*) FROM public.approval_requests),'otp',(SELECT count(*) FROM public.bizportal_email_otp_codes)) AS snapshot`)).rows[0].snapshot;
 const before=await state();
 const url="/memberships/80/historical-correction-legacy-line-review-preview";
 const flag="BAYU_LEGACY_LINE_REVIEW_DEV_ENABLED";
 const prior=process.env[flag];
 const token=fixtureAuth.createToken(9001,"owner");
 const authorized=()=>request(app).get(url).set("Authorization","Bearer "+token);
 try{
  useActualAuth=true;reviewRequestEnabled=true;projectionPreviewEnabled=true;scopedSourceRead=false;
  delete process.env[flag];
  expect((await authorized()).status).toBe(404);
  expect(queried).toBe(0);
  process.env[flag]="true";
  expect((await request(app).get(url)).status).toBe(401);
  expect((await request(app).get(url).set("Authorization","Bearer invalid-fixture-token")).status).toBe(401);
  expect((await request(app).post(url).set("Authorization","Bearer "+token)).status).toBe(404);
  expect((await request(app).head(url).set("Authorization","Bearer "+token)).status).toBe(404);
  expect((await request(app).get(url+"?extra=1").set("Authorization","Bearer "+token)).status).toBe(404);
  expect((await request(app).get("/memberships/81/historical-correction-legacy-line-review-preview").set("Authorization","Bearer "+token)).status).toBe(404);
  expect(queried).toBe(0);
  // Exact route is not admitted by the existing external DEV ingress.
  expect(isAllowedDevStagingRequest("GET","/api"+url,{BAYU_LEGACY_LINE_REVIEW_DEV_ENABLED:"true",BAYU_PROJECTION_REVIEW_PREVIEW_DEV_ENABLED:"true",BAYU_PROJECTION_REVIEW_PREVIEW_INGRESS_DEV_ENABLED:"true",BAYU_FINANCE_REVIEW_REQUEST_DEV_ENABLED:"true"})).toBe(false);
  const positive=await authorized();
  expect(positive.status).toBe(200);
  expect(positive.body.status).toBe("LEGACY_PARENT_ASSOCIATION_VERIFIED_REVIEW_ONLY");
  expect(positive.body.rawNullCompanyCount).toBe(6);
  expect(positive.headers["cache-control"]).toBe("no-store");
  for(const k of ["executionAllowed","postingAuthorized","accessAuthorized","ownerOtpIssuanceEnabled","financeDecisionVerified"])expect(positive.body[k]).toBe(false);
  expect(positive.body.draft).toBeNull();expect(positive.body.decision).toBe("NO_GO");
  expect(Object.hasOwn(positive.body,"publicLines")).toBe(false);
  expect(Object.hasOwn(positive.body,"entries")).toBe(false);
  expect(lastTransactionWasReadOnly).toBe(true);
  scopedSourceRead=true;
  const limited=await authorized();
  expect(limited.status).toBe(200);
  expect(limited.body.evidenceDigest).toBeNull();
  expect(limited.body.executionAllowed).toBe(false);
  scopedSourceRead=false;
  await pool.query("UPDATE public.users SET is_active=false WHERE id=9002");
  try{expect((await authorized()).status).toBe(403)}finally{await pool.query("UPDATE public.users SET is_active=true WHERE id=9002")}
  await pool.query("UPDATE sport_center.users SET account_status='inactive' WHERE id=9001");
  try{expect([401,403]).toContain((await authorized()).status)}finally{await pool.query("UPDATE sport_center.users SET account_status='active' WHERE id=9001")}
  expect(writeAttempted).toBe(false);
  expect(await state()).toEqual(before);
  console.log("LEGACY_SOURCE_ROUTE_ACTUAL_HTTP_MIDDLEWARE_SYNTHETIC_OWNER=PASS");
  console.log(legacyCapturePath?"LEGACY_SOURCE_ROUTE_REAL_SOURCE_READ_ONLY=PASS":"LEGACY_SOURCE_ROUTE_SYNTHETIC_SOURCE_READ_ONLY=PASS");
  console.log("LEGACY_SOURCE_ROUTE_DEFAULT_OFF_INGRESS_RLS_AND_SCOPE_REFUSAL=PASS");
  console.log("LEGACY_SOURCE_ROUTE_NO_RAW_EVIDENCE_OR_MUTATION=PASS");
  console.log("LEGACY_REAL_OWNER_SESSION_NOT_TESTED");
 }finally{
  useActualAuth=false;scopedSourceRead=false;reviewRequestEnabled=false;projectionPreviewEnabled=false;
  if(prior===undefined)delete process.env[flag];else process.env[flag]=prior;
 }
},60000);
