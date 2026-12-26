import { test, expect, beforeAll, afterAll, afterEach, describe } from "@jest/globals";
import express from "express";
import request from "supertest";
import pg from "pg";
import { readFileSync } from "node:fs";
import {createHash} from "node:crypto";
import { pool as appPool } from "@workspace/db";
import { createToken } from "../../lib/auth";
import router from "../corporateGymDrafts";
import { readCorporateGymInvoiceDocument } from "../../services/corporateGymInvoiceDocument";
import { processX904AutomaticCommands } from "../../services/x904AutomaticCommandWorker";

const url=process.env.CORPORATE_GYM_ISOLATED_PG;
if (url && (url !== "postgresql://postgres:isolated@127.0.0.1:55473/corporate_gym_isolated" ||
  process.env.SUPABASE_DATABASE_URL_DEV !== "postgresql://sc_booking_dev_writer:isolated@127.0.0.1:55473/corporate_gym_isolated" ||
  process.env.NODE_ENV !== "test" || process.env.APP_ENV !== "development" ||
  process.env.GYM_CORPORATE_DRAFT_ENABLED !== "true" || !!process.env.SUPABASE_DATABASE_URL))
  throw new Error("DISPOSABLE_CORPORATE_GYM_DB_REQUIRED");
const suite=url?describe:describe.skip;
suite("corporate GYM draft real HTTP / disposable PostgreSQL",()=>{
  const pool=new pg.Pool({connectionString:url});
  const app=express();
  app.use(express.json());
  app.use((req,_res,next)=>{ Object.assign(req,{log:{error:()=>{}}});next(); });
  app.use(router);
  const admin="Bearer "+createToken(1,"owner");
  const customer="Bearer "+createToken(3,"customer");
  const ordinaryAdmin="Bearer "+createToken(4,"admin");
  const root="/corporate-gym/drafts";
  let id=0,old=0;
  const year=new Date().getUTCFullYear()+1;
  const proposal={companyId:2,contractNumber:"QA-001",startDate:`${year}-01-01`,endDate:`${year}-03-31`,seatCount:2,ratePerSeat:250000,topDays:30,billingCycle:"monthly"};
  let revision="";
  afterEach(()=>{ delete process.env.GYM_CORPORATE_X904_COMMANDS_ENABLED; });
  beforeAll(async()=>{
    process.env.GYM_CORPORATE_DEV_RECEIVING_BANK_ACCOUNT_ID="1"; // disposable QA bank only
    if((await pool.query("SELECT to_regnamespace('sport_center') AS existing")).rows[0].existing) throw Error("Database must be empty");
    await pool.query(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE sport_center_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
      CREATE ROLE sc_booking_dev_writer LOGIN PASSWORD 'isolated' NOSUPERUSER NOBYPASSRLS;
      CREATE ROLE sc_unapproved_dev_login LOGIN PASSWORD 'isolated' NOSUPERUSER NOBYPASSRLS;
      GRANT sport_center_app TO sc_booking_dev_writer,sc_unapproved_dev_login WITH INHERIT TRUE, SET FALSE;
      CREATE ROLE bizportal_finance_cst_login_dev LOGIN PASSWORD 'isolated' NOSUPERUSER NOBYPASSRLS;
      CREATE ROLE bizportal_finance_diva_login_dev LOGIN PASSWORD 'isolated' NOSUPERUSER NOBYPASSRLS;
      CREATE SCHEMA sport_center; GRANT USAGE ON SCHEMA sport_center TO sport_center_app,anon,authenticated;
      CREATE TABLE sport_center.users(id int PRIMARY KEY,name text,company_name text,role text,account_status text,account_type text,payment_terms_days int,allow_monthly_billing boolean,monthly_credit_limit numeric);
      INSERT INTO sport_center.users VALUES (1,'QA Owner',null,'owner','active','personal',0,false,0),(2,'QA Company','PT QA','customer','active','company',30,true,1200000),(3,'QA Customer',null,'customer','active','personal',0,false,0),(4,'QA Admin',null,'admin','active','personal',0,false,0);
      CREATE TABLE sport_center.sport_memberships(id int PRIMARY KEY,name text); INSERT INTO sport_center.sport_memberships VALUES(10,'QA A'),(11,'QA B'),(12,'QA C');
      CREATE TABLE sport_center.gym_x904_member_mapping(membership_id int,status text,device_serial text); INSERT INTO sport_center.gym_x904_member_mapping VALUES(10,'verified','TDBD234200545');
      CREATE TABLE sport_center.x904_user_commands(id int); CREATE TABLE sport_center.sport_membership_payments(id int);
      GRANT SELECT ON sport_center.users,sport_center.sport_memberships,sport_center.gym_x904_member_mapping TO sport_center_app;`);
    await pool.query(readFileSync(new URL("./fixtures/corporateGymInvoice.fixture.sql",import.meta.url),"utf8"));
    await pool.query(readFileSync(new URL("../../../migrations/20261221_corporate_gym_draft.sql",import.meta.url),"utf8"));
    await pool.query(readFileSync(new URL("../../../migrations/20261222_corporate_gym_credit_requests.sql",import.meta.url),"utf8"));
    await pool.query(readFileSync(new URL("../../../migrations/20261223_corporate_gym_invoice_issue.sql",import.meta.url),"utf8"));
    await pool.query(readFileSync(new URL("../../../migrations/20261224_corporate_gym_settlement_lifecycle.sql",import.meta.url),"utf8"));
    await pool.query(readFileSync(new URL("../../../migrations/20261225_corporate_gym_deny_first_enrollment.sql",import.meta.url),"utf8"));
    await pool.query(readFileSync(new URL("../../../migrations/20261226_corporate_gym_claim_gate.sql",import.meta.url),"utf8"));
    await pool.query(readFileSync(new URL("../../../migrations/20261227_corporate_gym_ar_subledger.sql",import.meta.url),"utf8"));
    await pool.query("SET sport_center.cg_dev_runtime_actor='sc_booking_dev_writer';\n"+readFileSync(new URL("../../../migrations/20261228_corporate_gym_finance_bridge.sql",import.meta.url),"utf8")+"\nRESET sport_center.cg_dev_runtime_actor;");
    await pool.query(readFileSync(new URL("../../../migrations/20261229_corporate_gym_report_and_recovery.sql",import.meta.url),"utf8"));
    await pool.query("GRANT SELECT ON public.cg_qa_projection_switch TO sc_cg_finance_dev_v1");
    await pool.query(readFileSync(new URL("../../../migrations/rollback/20261229_corporate_gym_phase9_pre_transaction.sql",import.meta.url),"utf8"));
    const rollbackState=(await pool.query("SELECT to_regclass('public.cg_corporate_ar_aging_dev') IS NULL AS report_removed,to_regclass('sport_center.cg_dev_bank_sync_proofs') IS NULL AS proof_removed,to_regclass('public.ar_subledger') IS NOT NULL AS central_ar_intact")).rows[0];
    expect(rollbackState).toEqual({report_removed:true,proof_removed:true,central_ar_intact:true});
    await pool.query(readFileSync(new URL("../../../migrations/20261229_corporate_gym_report_and_recovery.sql",import.meta.url),"utf8"));
  });
  afterAll(async()=>{delete process.env.GYM_CORPORATE_DEV_RECEIVING_BANK_ACCOUNT_ID;await appPool.end();await pool.end();});
  test("anonymous and customer refused; owner can list company",async()=>{
    expect((await request(app).get(root)).status).toBe(401);
    expect((await request(app).get(root).set("Authorization",customer)).status).toBe(403);
    const r=await request(app).get(root+"/companies").set("Authorization",admin);
    expect(r.status).toBe(200);expect(r.body).toEqual([{id:2,name:"PT QA",payment_terms_days:30}]);
  });
  test("contract creation validates actual company and duplicate contract",async()=>{
    expect((await request(app).post(root).set("Authorization",admin).send({...proposal,companyId:3})).status).toBe(404);
    const r=await request(app).post(root).set("Authorization",admin).send(proposal);
    expect(r.status).toBe(201); id=r.body.id;
    expect((await request(app).post(root).set("Authorization",admin).send(proposal)).status).toBe(409);
  });
  test("concurrent seat additions never overbook; mapping is read only",async()=>{
    const path=root+"/"+id+"/roster";
    const send=(code:string,name:string,member:number)=>request(app).post(path).set("Authorization",admin).send({employeeCode:code,employeeName:name,membershipId:member});
    expect((await send("BAD","Wrong",10)).status).toBe(409);
    const first=await send("A","QA A",10);expect(first.status).toBe(201);old=first.body.id;
    const r=await Promise.all([send("B","QA B",11),send("C","QA C",12)]);
    expect(r.map(x=>x.status).sort()).toEqual([201,409]);
    const list=await request(app).get(path).set("Authorization",admin);
    expect(list.body).toHaveLength(2);expect(list.body.find((x:any)=>x.id===old).x904_mapping).toBe("mapping_exists");
  });
  test("replacement keeps history, cannot reuse stale row, preview stays fixed",async()=>{
    const path=root+"/"+id+"/roster";
    const next={employeeCode:"NEW",employeeName:"QA Replacement",replacesId:old};
    expect((await request(app).post(path).set("Authorization",admin).send(next)).status).toBe(201);
    expect((await request(app).post(path).set("Authorization",admin).send({...next,employeeCode:"OTHER"})).status).toBe(409);
    const r=await request(app).post(root+"/"+id+"/invoice-preview").set("Authorization",admin).send({invoiceDate:`${year}-01-01`,periodMonth:`${year}-01`});
    expect(r.status).toBe(200);expect(r.body.subtotalBeforeTax).toBe(500000);expect(r.body.dueDate).toBe(`${year}-01-31`);expect(r.body.roster).toHaveLength(2);expect(r.body.paymentStatus).toBe("not_issued");expect(r.body.accessStatus).toBe("not_authorized");
    const history=await request(app).get(path).set("Authorization",admin);expect(history.body).toHaveLength(3);expect(history.body.find((x:any)=>x.id===old).replaced_at).not.toBeNull();
  });
  test("client RLS and no machine or financial side effects", async()=>{
    const result=await pool.query(`SELECT
      has_table_privilege('anon','sport_center.corporate_gym_roster_drafts','SELECT') AS anon_read,
      has_table_privilege('authenticated','sport_center.corporate_gym_contract_drafts','INSERT') AS client_insert,
      has_table_privilege('sport_center_app','sport_center.corporate_gym_roster_drafts','DELETE') AS app_delete,
      (SELECT count(*)::int FROM sport_center.x904_user_commands) AS commands,
      (SELECT count(*)::int FROM sport_center.sport_membership_payments) AS payments,
      (SELECT count(*)::int FROM sport_center.company_invoices) AS invoices,
      (SELECT count(*)::int FROM sport_center.corporate_gym_draft_audit) AS audits`);
    expect(result.rows[0]).toEqual({anon_read:false,client_insert:false,app_delete:false,commands:0,payments:0,invoices:0,audits:4});
  });
  test("only Owner/Super Admin can approve exact roster and explicit terms",async()=>{
    const base=root+"/"+id;
    const state=await request(app).get(base+"/credit").set("Authorization",admin);
    expect(state.status).toBe(200);revision=state.body.revision;
    expect((await request(app).post(base+"/finance-request").set("Authorization",admin).send({rosterRevision:revision,periodMonth:`${year}-01`,grossReservation:550000})).status).toBe(409);
    const approval={rosterRevision:revision,graceDays:7,proration:"full_period"};
    expect((await request(app).post(base+"/approve-credit").set("Authorization",ordinaryAdmin).send(approval)).status).toBe(403);
    expect((await request(app).post(base+"/approve-credit").set("Authorization",admin).send({...approval,rosterRevision:"stale"})).status).toBe(409);
    await pool.query("UPDATE sport_center.users SET allow_monthly_billing=false WHERE id=2");
    expect((await request(app).post(base+"/approve-credit").set("Authorization",admin).send(approval)).status).toBe(409);
    await pool.query("UPDATE sport_center.users SET allow_monthly_billing=true WHERE id=2");
    const r=await request(app).post(base+"/approve-credit").set("Authorization",admin).send(approval);
    expect(r.status).toBe(201);expect(r.body.accessStatus).toBe("not_authorized");
    expect((await request(app).post(base+"/approve-credit").set("Authorization",admin).send(approval)).status).toBe(409);
    expect((await request(app).post(base+"/roster").set("Authorization",admin).send({employeeCode:"BYPASS",employeeName:"QA Bypass",replacesId:old})).status).toBe(409);
  });
  test("concurrent invoice intent deduplicates and respects existing outstanding plus reservations",async()=>{
    const endpoint=root+"/"+id+"/finance-request";
    const submit=(periodMonth:string,grossReservation=550000)=>request(app).post(endpoint).set("Authorization",admin).send({rosterRevision:revision,periodMonth,grossReservation});
    await pool.query("INSERT INTO sport_center.company_invoices(invoice_number,company_customer_id,period_month,invoice_status,status,net_amount,paid_amount,remaining_amount) VALUES('QA-LEGACY',2,'2099-01','unpaid','unpaid',100000,0,100000)");
    const concurrent=await Promise.all([submit(`${year}-01`),submit(`${year}-01`)]);
    expect(concurrent.map(r=>r.status).sort()).toEqual([200,201]);expect(concurrent[0].body.id).toBe(concurrent[1].body.id);
    expect((await submit(`${year}-01`,560000)).status).toBe(409);
    expect((await submit(`${year}-02`,499999)).status).toBe(400);
    const second=await submit(`${year}-02`);expect(second.status).toBe(201);
    expect((await submit(`${year}-03`)).status).toBe(400);
    const result=await pool.query("SELECT count(*)::int n,sum(reserved_gross)::int gross,min(jsonb_array_length(roster_snapshot))::int seats FROM sport_center.corporate_gym_finance_requests");
    expect(result.rows[0]).toEqual({n:2,gross:1100000,seats:2});
    const after=await request(app).get(root+"/"+id+"/credit").set("Authorization",admin);
    expect(after.body.requests).toHaveLength(2);
  });
  test("approved roster replacement request cannot alter old seat or execute X904",async()=>{
    const base=root+"/"+id;
    const roster=(await request(app).get(base+"/roster").set("Authorization",admin)).body;
    const seat=roster.find((r:any)=>r.replaced_at===null);
    const replace={rosterRevision:revision,oldRosterId:seat.id,employeeCode:"QA-REPLACE",employeeName:"QA Future",effectiveDate:proposal.startDate};
    const r=await request(app).post(base+"/replacement-request").set("Authorization",admin).send(replace);
    expect(r.status).toBe(201);expect(r.body.status).toBe("pending_access_review");
    expect((await request(app).post(base+"/replacement-request").set("Authorization",admin).send({...replace,employeeCode:"QA-DUP"})).status).toBe(409);
    const after=(await request(app).get(base+"/roster").set("Authorization",admin)).body;
    expect(after).toEqual(roster);
    const state=(await request(app).get(base+"/credit").set("Authorization",admin)).body;
    expect(state.replacements).toHaveLength(1);expect(state.accessStatus).toBe("not_authorized");
    const check=await pool.query(`SELECT (SELECT count(*)::int FROM sport_center.company_invoices) AS invoices,
      (SELECT count(*)::int FROM sport_center.sport_membership_payments) AS payments,
      (SELECT count(*)::int FROM sport_center.x904_user_commands) AS commands,
      has_table_privilege('sport_center_app','sport_center.corporate_gym_credit_approvals','UPDATE') AS can_edit_approval,
      has_table_privilege('authenticated','sport_center.corporate_gym_finance_requests','SELECT') AS client_read`);
    expect(check.rows[0]).toEqual({invoices:1,payments:0,commands:0,can_edit_approval:false,client_read:false});
  });


  test("canonical invoice review, atomic rollback, concurrent issuance and GL parity",async()=>{
    const date=String((await pool.query("SELECT (NOW() AT TIME ZONE 'Asia/Jakarta')::date::text AS day")).rows[0].day);
    const month=date.slice(0,7),start=month+"-01";
    const finish=new Date(Date.UTC(Number(date.slice(0,4)),Number(date.slice(5,7)),0)).toISOString().slice(0,10);
    await pool.query("UPDATE sport_center.users SET monthly_credit_limit=3000000,ppn_enabled=true,withholding_tax_enabled=true,withholding_tax_rate=10 WHERE id=2");
    await pool.query("INSERT INTO public.financial_periods(company_id,year,month,is_closed) VALUES(1,$1,$2,false)",[Number(date.slice(0,4)),Number(date.slice(5,7))]);
    const c=await request(app).post(root).set("Authorization",admin).send({...proposal,contractNumber:"QA-ISSUE",startDate:start,endDate:finish,seatCount:1,ratePerSeat:100000});
    expect(c.status).toBe(201);
    const base=root+"/"+c.body.id;
    expect((await request(app).post(base+"/roster").set("Authorization",admin).send({employeeCode:"QA-ISSUE-E1",employeeName:"QA Issue Employee"})).status).toBe(201);
    const rev=(await request(app).get(base+"/credit").set("Authorization",admin)).body.revision;
    expect((await request(app).post(base+"/approve-credit").set("Authorization",admin).send({rosterRevision:rev,graceDays:7,proration:"full_period"})).status).toBe(201);
    const intent=await request(app).post(base+"/finance-request").set("Authorization",admin).send({rosterRevision:rev,periodMonth:month,grossReservation:120000});
    expect(intent.status).toBe(201);
    const endpoint=base+"/finance-request/"+intent.body.id;
    const review=await request(app).get(endpoint+"/review").set("Authorization",admin);
    expect(review.status).toBe(200);
    expect(review.body.tax).toMatchObject({dpp:100000,dppNilaiLain:91667,ppn:11000,pph:10000,gross:111000,net:101000});
    const issue=(hash=review.body.reviewRevision,auth=admin)=>request(app).post(endpoint+"/issue").set("Authorization",auth).send({reviewRevision:hash});
    expect((await issue("stale")).status).toBe(409);
    expect((await issue(review.body.reviewRevision,ordinaryAdmin)).status).toBe(403);
    const counts=async()=> (await pool.query(`SELECT
      (SELECT count(*)::int FROM sport_center.corporate_gym_invoice_bindings) AS bindings,
      (SELECT count(*)::int FROM sport_center.corporate_gym_invoice_postings) AS receipts,
      (SELECT count(*)::int FROM public.accounting_entries) AS entries,
      (SELECT count(*)::int FROM public.fleet_ledger_entries) AS projection,
      (SELECT count(*)::int FROM sport_center.company_invoices) AS invoices,
      (SELECT count(*)::int FROM sport_center.accounting_journals) AS local,
      (SELECT count(*)::int FROM public.bank_mutations) AS bank,
      (SELECT count(*)::int FROM sport_center.x904_user_commands) AS commands,
      (SELECT count(*)::int FROM sport_center.sport_membership_payments) AS payments`)).rows[0];
    const before={bindings:0,receipts:0,entries:0,projection:0,invoices:1,local:0,bank:0,commands:0,payments:0};
    await pool.query("UPDATE public.financial_periods SET is_closed=true");
    expect((await issue()).status).toBe(400);expect(await counts()).toEqual(before);
    await pool.query("UPDATE public.financial_periods SET is_closed=false");
    await pool.query("UPDATE public.cg_qa_projection_switch SET enabled=false");
    expect((await issue()).status).toBe(400);expect(await counts()).toEqual(before);
    await pool.query("UPDATE public.cg_qa_projection_switch SET enabled=true");
    const results=await Promise.all([issue(),issue()]);
    expect(results.map(r=>r.status).sort()).toEqual([200,201]);
    const receipt=results.find(r=>r.status===201)!.body;
    expect(receipt.invoiceId).toBe(results.find(r=>r.status===200)!.body.invoiceId);
    expect(receipt).toMatchObject({gross:111000,net:101000,paymentStatus:"unpaid",accessStatus:"not_authorized"});
    const doc=await readCorporateGymInvoiceDocument(receipt.invoiceId);
    expect(doc).toMatchObject({kind:"corporate_gym",contractNumber:"QA-ISSUE",seatCount:1,ratePerSeat:100000,subtotal:100000,gross:111000,net:101000,cash:0,withheld:0,cashRemaining:101000,grossRemaining:111000,status:"unpaid",issuedOn:review.body.issueDate,dueOn:review.body.dueDate});
    expect(JSON.stringify(doc)).not.toContain("QA Issue Employee");
    expect(await readCorporateGymInvoiceDocument(1)).toBeNull();
    expect(await counts()).toEqual({...before,bindings:1,receipts:1,entries:1,projection:3,invoices:2,local:1});
    const invoice=(await pool.query("SELECT invoice_number,invoice_status,status,grand_total::int,net_amount::int,paid_amount::int,remaining_amount::int FROM sport_center.company_invoices WHERE id=$1",[receipt.invoiceId])).rows[0];
    expect(invoice).toEqual({invoice_number:receipt.invoiceNumber,invoice_status:"unpaid",status:"unpaid",grand_total:111000,net_amount:101000,paid_amount:0,remaining_amount:101000});
    const ar=(await pool.query(`SELECT e.status,e.entry_status,e.total_debit::int,e.total_credit::int,sum(l.debit)::int debit,sum(l.credit)::int credit
      FROM public.accounting_entries e JOIN public.accounting_entry_lines l ON l.entry_id=e.id WHERE e.id=$1 GROUP BY e.id`,[receipt.entryId])).rows[0];
    expect(ar).toEqual({status:"posted",entry_status:"POSTED",total_debit:111000,total_credit:111000,debit:111000,credit:111000});
    const attribution=(await pool.query(`SELECT i.company_customer_id AS customer_company,e.company_id AS posting_company,
      count(DISTINCT l.company_id)::int AS line_companies
      FROM sport_center.company_invoices i JOIN sport_center.corporate_gym_invoice_bindings b ON b.invoice_id=i.id
      JOIN sport_center.corporate_gym_invoice_postings p USING(finance_request_id)
      JOIN public.accounting_entries e ON e.id=p.public_entry_id
      JOIN public.accounting_entry_lines l ON l.entry_id=e.id
      WHERE i.id=$1 GROUP BY i.id,e.id`,[receipt.invoiceId])).rows[0];
    expect(attribution).toEqual({customer_company:2,posting_company:1,line_companies:1});
    expect((await pool.query("SELECT company_id FROM public.accounting_entry_lines WHERE entry_id=$1",[receipt.entryId])).rows.every((x:any)=>x.company_id===1)).toBe(true);
    // The app role retains the legacy AR path but cannot see or mutate Corporate GYM rows.
    const appAr=await appPool.query(`SELECT
      count(*) FILTER(WHERE invoice_number='QA-BIZPORTAL-LEGACY')::int AS legacy_rows,
      count(*) FILTER(WHERE sc_corporate_invoice_id IS NOT NULL)::int AS corporate_rows
      FROM public.ar_subledger`);
    expect(appAr.rows[0]).toEqual({legacy_rows:1,corporate_rows:0});
    expect((await pool.query(`SELECT has_table_privilege('sc_cg_finance_dev_v1','sport_center.company_invoices','SELECT') AS direct_invoice_read,
      has_table_privilege('sc_cg_finance_dev_v1','sport_center.cg_finance_bound_invoices','SELECT') AS bound_view_read`)).rows[0])
      .toEqual({direct_invoice_read:false,bound_view_read:true});
    const financeClient=await pool.connect();
    try {
      await financeClient.query("BEGIN");
      await financeClient.query("SET LOCAL ROLE sc_cg_finance_dev_v1");
      const bound=(await financeClient.query("SELECT count(*)::int AS n FROM sport_center.cg_finance_bound_invoices")).rows[0];
      expect(bound.n).toBe(1);
      await expect(financeClient.query("SELECT count(*) FROM sport_center.company_invoices")).rejects.toMatchObject({code:"42501"});
      await financeClient.query("ROLLBACK");
    } finally { financeClient.release(); }

    const arPolicy=(await pool.query(`SELECT policyname,roles::text FROM pg_policies
      WHERE schemaname='public' AND tablename='ar_subledger' AND policyname LIKE 'cg_ar_%' ORDER BY policyname`)).rows;
    expect(arPolicy).toEqual([
      {policyname:"cg_ar_app_legacy_scope",roles:"{sport_center_app}"},
      {policyname:"cg_ar_insert",roles:"{sc_cg_finance_dev_v1}"},
      {policyname:"cg_ar_scope",roles:"{sc_cg_finance_dev_v1}"},
      {policyname:"cg_ar_select",roles:"{sc_cg_finance_dev_v1}"},
      {policyname:"cg_ar_update",roles:"{sc_cg_finance_dev_v1}"}
    ]);
    // Reversal is deliberately unavailable: immutable source and journal fail closed.
    await expect(pool.query("DELETE FROM public.ar_subledger WHERE sc_corporate_invoice_id=$1",[receipt.invoiceId])).rejects.toMatchObject({code:"23514"});
    await expect(pool.query("UPDATE public.accounting_entries SET description=description||' QA-UNSAFE' WHERE id=$1",[receipt.entryId])).rejects.toMatchObject({code:"23514"});
    expect((await pool.query("SELECT is_voided,is_reversed,void_entry_id FROM public.accounting_entries WHERE id=$1",[receipt.entryId])).rows[0])
      .toEqual({is_voided:false,is_reversed:false,void_entry_id:null});

    expect((await pool.query("SELECT count(*)::int n,sum(tax_amount)::int tax FROM public.gl_tax_lines")).rows[0]).toEqual({n:1,tax:11000});
    expect((await pool.query("SELECT count(*)::int n,sum(tax_amount)::int tax FROM sport_center.tax_transactions")).rows[0]).toEqual({n:1,tax:11000});
    await expect(appPool.query("UPDATE sport_center.company_invoices SET paid_amount=1 WHERE id=$1",[receipt.invoiceId])).rejects.toMatchObject({code:"23514"});
    await expect(appPool.query("INSERT INTO sport_center.company_invoice_items(invoice_id) VALUES($1)",[receipt.invoiceId])).rejects.toMatchObject({code:"23514"});
    await expect(appPool.query("INSERT INTO sport_center.sport_bookings(company_invoice_id) VALUES($1)",[receipt.invoiceId])).rejects.toMatchObject({code:"23514"});
    await appPool.query("UPDATE sport_center.company_invoices SET notes='QA ordinary edit' WHERE invoice_number='QA-LEGACY'");
    const state=await request(app).get(base+"/credit").set("Authorization",admin);
    expect(state.body.requests[0]).toMatchObject({status:"issued",invoice_id:receipt.invoiceId,invoice_number:receipt.invoiceNumber});
    const repeated=await request(app).post(base+"/finance-request").set("Authorization",admin).send({rosterRevision:rev,periodMonth:month,grossReservation:120000});
    expect(repeated.status).toBe(200);expect(repeated.body.status).toBe("issued");
    expect(await counts()).toEqual({...before,bindings:1,receipts:1,entries:1,projection:3,invoices:2,local:1});
  });

  test("corporate bank settlement and X904 ACK-gated replacement, overdue cycle and reactivation",async()=>{
    process.env.GYM_CORPORATE_X904_COMMANDS_ENABLED="true";
    const day=String((await pool.query("SELECT (NOW() AT TIME ZONE 'Asia/Jakarta')::date::text AS day")).rows[0].day);
    const month=day.slice(0,7),start=month+"-01";
    const finish=new Date(Date.UTC(Number(day.slice(0,4)),Number(day.slice(5,7)),0)).toISOString().slice(0,10);
    await pool.query("INSERT INTO sport_center.users(id,name,company_name,role,account_status,account_type,payment_terms_days,allow_monthly_billing,monthly_credit_limit) VALUES(5,'Diva Servis','PT Diva Servis','customer','active','company',30,true,3000000)");
    await pool.query("INSERT INTO sport_center.sport_memberships VALUES(20,'QA CORPORATE OLD'),(21,'QA CORPORATE NEW')");
    await pool.query("INSERT INTO sport_center.gym_x904_member_mapping(membership_id,status,device_serial,user_pin) VALUES(20,'verified','TDBD234200545','801'),(21,'verified','TDBD234200545','802')");
    await pool.query("INSERT INTO sport_center.gym_x904_lan_users(device_serial,user_pin,device_uid,display_name,device_role) VALUES('TDBD234200545','801',801,'QA CORPORATE OLD',0),('TDBD234200545','802',802,'QA CORPORATE NEW',0)");
    const snapshot=async(oldGroup:number,newGroup:number)=>{
      const users=[{pin:"801",name:"QA CORPORATE OLD",group:oldGroup,role:0,enabled:true},{pin:"802",name:"QA CORPORATE NEW",group:newGroup,role:0,enabled:true}];
      await pool.query("INSERT INTO sport_center.gym_x904_access_snapshots(device_serial,observed_at,user_count,users) VALUES('TDBD234200545',now(),2,$1::jsonb)",[JSON.stringify(users)]);
    };
    const ack=async(commandId:string,uid:number,target:number,oldGroup:number,newGroup:number)=>{
      // Test-only VMSC-shaped ACK fixture; no simulated evidence ever leaves CI.
      await pool.query("UPDATE sport_center.x904_user_commands SET state='completed',completed_at=now()-interval '1 second',result=$2::jsonb WHERE command_id=$1::uuid",[commandId,JSON.stringify({readBackConfirmed:true,deviceUid:uid,beforeCount:2,afterCount:2,afterGroup:target})]);
      await snapshot(oldGroup,newGroup);
    };
    await snapshot(2,2);
    const c=await request(app).post(root).set("Authorization",admin).send({...proposal,companyId:5,contractNumber:"QA-ACCESS",startDate:start,endDate:finish,seatCount:1,ratePerSeat:150000,topDays:0});
    expect(c.status).toBe(201);
    const base=root+"/"+c.body.id;
    const old=await request(app).post(base+"/roster").set("Authorization",admin).send({employeeCode:"OLD",employeeName:"QA CORPORATE OLD",membershipId:20});
    expect(old.status).toBe(201);const oldId=old.body.id;
    let rev=(await request(app).get(base+"/credit").set("Authorization",admin)).body.revision;
    expect((await request(app).post(base+"/approve-credit").set("Authorization",admin).send({rosterRevision:rev,graceDays:0,proration:"full_period"})).status).toBe(201);
    const reg=await request(app).post(base+"/roster/"+oldId+"/register-x904").set("Authorization",admin);
    expect(reg.status).toBe(201);expect(reg.body.accessStatus).toBe("held_group_2");
    const intent=await request(app).post(base+"/finance-request").set("Authorization",admin).send({rosterRevision:rev,periodMonth:month,grossReservation:150000});
    expect(intent.status).toBe(201);
    const endpoint=base+"/finance-request/"+intent.body.id;
    const review=await request(app).get(endpoint+"/review").set("Authorization",admin);
    expect(review.status).toBe(200);
    const invoice=await request(app).post(endpoint+"/issue").set("Authorization",admin).send({reviewRevision:review.body.reviewRevision});
    expect(invoice.status).toBe(201);
    const divaLedger=(await pool.query(`SELECT i.company_customer_id,e.company_id AS posting_company,
      count(DISTINCT l.company_id)::int AS line_companies
      FROM sport_center.company_invoices i JOIN sport_center.corporate_gym_invoice_bindings b ON b.invoice_id=i.id
      JOIN sport_center.corporate_gym_invoice_postings p USING(finance_request_id)
      JOIN public.accounting_entries e ON e.id=p.public_entry_id
      JOIN public.accounting_entry_lines l ON l.entry_id=e.id
      WHERE i.id=$1 GROUP BY i.id,e.id`,[invoice.body.invoiceId])).rows[0];
    expect(divaLedger).toEqual({company_customer_id:5,posting_company:1,line_companies:1});
    expect((await pool.query("SELECT count(*)::int AS n FROM public.accounting_entries WHERE company_id=5 AND source_id=$1",[invoice.body.invoiceId])).rows[0].n).toBe(0);

    const access=(rid:number)=>request(app).post(base+"/roster/"+rid+"/access-review").set("Authorization",admin);
    let first=await access(oldId);expect({status:first.status,body:first.body}).toMatchObject({status:200});expect(first.body).toMatchObject({status:"awaiting_ack",targetGroup:1,eligibility:"eligible_top"});
    expect((await access(oldId)).body.commandId).toBe(first.body.commandId);
    // Claim authorization is not frozen at queue time.
    const claimAllowed=async(commandId:string)=>(await pool.query("SELECT sport_center.cg_claim_allowed($1) AS allowed",[commandId])).rows[0].allowed;
    expect(await claimAllowed(first.body.commandId)).toBe(true);
    await pool.query("UPDATE sport_center.corporate_gym_invoice_bindings SET issued_on=$2::date-1,due_on=$2::date-1 WHERE finance_request_id=$1",[intent.body.id,day]);
    expect(await claimAllowed(first.body.commandId)).toBe(false);
    const stale=await pool.query("UPDATE sport_center.x904_user_commands SET state='claimed' WHERE command_id=$1 RETURNING command_id",[first.body.commandId]);
    expect(stale.rowCount).toBe(0);
    // A verified change of direction permits cancellation only before any claim.
    expect((await pool.query("SELECT sport_center.cg_cancel_stale_queued($1,1) AS ok",[first.body.commandId])).rows[0].ok).toBe(true);
    const firstId=first.body.commandId;
    expect((await pool.query("SELECT state,attempts FROM sport_center.x904_user_commands WHERE command_id=$1",[firstId])).rows[0]).toEqual({state:"cancelled",attempts:0});
    await pool.query("UPDATE sport_center.corporate_gym_invoice_bindings SET issued_on=$2::date,due_on=$2::date WHERE finance_request_id=$1",[intent.body.id,day]);
    first=await access(oldId);expect(first.body.commandId).not.toBe(firstId);
    expect(await claimAllowed(first.body.commandId)).toBe(true);
    const claimed=await pool.query("SELECT sport_center.x904_claim_user_command() AS receipt");
    expect(claimed.rows[0].receipt.commandId).toBe(first.body.commandId);
    const lease=claimed.rows[0].receipt.leaseToken;
    const revalidate=async()=> (await pool.query("SELECT sport_center.cg_revalidate_claimed_command($1,$2) AS allowed",[first.body.commandId,lease])).rows[0].allowed;
    expect(await revalidate()).toBe(true);
    await pool.query("UPDATE sport_center.corporate_gym_invoice_bindings SET issued_on=$2::date-1,due_on=$2::date-1 WHERE finance_request_id=$1",[intent.body.id,day]);
    expect(await revalidate()).toBe(false);
    expect((await pool.query("SELECT sport_center.cg_cancel_stale_queued($1,1) AS ok",[first.body.commandId])).rows[0].ok).toBe(false);
    await pool.query("UPDATE sport_center.corporate_gym_invoice_bindings SET issued_on=$2::date,due_on=$2::date WHERE finance_request_id=$1",[intent.body.id,day]);
    expect(await revalidate()).toBe(true);
    await ack(first.body.commandId,801,1,1,2);
    expect((await access(oldId)).body.status).toBe("ack_confirmed");
    const rep=await request(app).post(base+"/replacement-request").set("Authorization",admin).send({rosterRevision:rev,oldRosterId:oldId,employeeCode:"NEW",employeeName:"QA CORPORATE NEW",membershipId:21,effectiveDate:day});
    expect(rep.status).toBe(201);
    const complete=()=>request(app).post(base+"/replacement-request/"+rep.body.id+"/complete").set("Authorization",admin);
    expect((await complete()).status).toBe(400);
    const suspend=await access(oldId);expect(suspend.body).toMatchObject({status:"awaiting_ack",targetGroup:2});
    expect((await complete()).status).toBe(400);
    await ack(suspend.body.commandId,801,2,2,2);
    const completed=await complete();expect(completed.status).toBe(201);expect(completed.body.invoiceChanged).toBe(false);
    const newId=completed.body.newRosterId;
    expect((await complete()).status).toBe(200);
    const history=(await request(app).get(base+"/roster").set("Authorization",admin)).body;
    expect(history.filter((x:any)=>x.replaced_at==null)).toHaveLength(1);
    expect(history.find((x:any)=>x.id===oldId).replaced_at).not.toBeNull();
    rev=(await request(app).get(base+"/credit").set("Authorization",admin)).body.revision;
    expect((await request(app).post(base+"/finance-request").set("Authorization",admin).send({rosterRevision:rev,periodMonth:month,grossReservation:150000})).body.status).toBe("issued");
    const next=await access(newId);expect(next.body).toMatchObject({status:"awaiting_ack",targetGroup:1});
    await ack(next.body.commandId,802,1,2,1);
    // Move fixture issue/due dates to yesterday to simulate elapsed TOP without altering the wall clock.
    await pool.query("UPDATE sport_center.corporate_gym_invoice_bindings SET issued_on=$2::date-1,due_on=$2::date-1 WHERE finance_request_id=$1",[intent.body.id,day]);
    const cycle=await request(app).post(root+"/qa/access-cycle").set("Authorization",admin);
    expect(cycle.status).toBe(200);
    const overdue=cycle.body.find((x:any)=>x.rosterId===newId);
    expect(overdue).toMatchObject({status:"awaiting_ack",targetGroup:2,eligibility:"suspend"});
    expect(await claimAllowed(overdue.commandId)).toBe(true);
    await ack(overdue.commandId,802,2,2,2);
    // Restore the true invoice dates before finance posting. Prior test-only
    // time travel is access-policy simulation, not an invoice amendment.
    await pool.query("UPDATE sport_center.corporate_gym_invoice_bindings SET issued_on=$2::date,due_on=$2::date WHERE finance_request_id=$1",[intent.body.id,day]);
    // Imported canonical bank row only; never create a second bank mutation.
    const raw=(await pool.query("INSERT INTO public.bank_mutation_imports(import_batch_id,unique_key,transaction_date,credit,debit,status) VALUES(100,'QA-CG-BANK',$1,60000,0,'IMPORTED') RETURNING id",[day])).rows[0].id;
    const mutation=(await pool.query(`INSERT INTO public.bank_mutations(company_id,bank_account_id,transaction_date,description,mutation_key,amount,credit_amount,debit_amount,direction,status,source,import_batch_id,import_row_id,canonical_key)
     VALUES(1,1,$1,'QA Corporate settlement','QA-CG-BANK',60000,60000,0,'IN','unmatched','bank_import',100,$2,'QA-CG-CANONICAL') RETURNING id`,[day,raw])).rows[0].id;
    const settleReview=()=>request(app).post(endpoint+"/settlement-review").set("Authorization",admin).send({mutationId:mutation});
    try {
      delete process.env.GYM_CORPORATE_DEV_RECEIVING_BANK_ACCOUNT_ID;
      expect((await settleReview()).status).toBe(400);
      process.env.GYM_CORPORATE_DEV_RECEIVING_BANK_ACCOUNT_ID="2";
      expect((await settleReview()).status).toBe(400);
      expect((await pool.query("SELECT status,journal_entry_id FROM public.bank_mutations WHERE id=$1",[mutation])).rows[0]).toEqual({status:"unmatched",journal_entry_id:null});
    } finally {
      process.env.GYM_CORPORATE_DEV_RECEIVING_BANK_ACCOUNT_ID="1";
    }
    const sr=await settleReview();expect(sr.status).toBe(200);expect(sr.body.amount).toBe(60000);expect(sr.body.remainingAfter).toBe(90000);
    const settle=(hash=sr.body.reviewRevision)=>request(app).post(endpoint+"/settle").set("Authorization",admin).send({mutationId:mutation,reviewRevision:hash});
    expect((await settle("stale")).status).toBe(409);
    await pool.query("UPDATE public.cg_qa_projection_switch SET enabled=false");
    expect((await settle()).status).toBe(400);
    expect((await pool.query("SELECT status,journal_entry_id FROM public.bank_mutations WHERE id=$1",[mutation])).rows[0]).toEqual({status:"unmatched",journal_entry_id:null});
    expect((await pool.query("SELECT count(*)::int AS n FROM sport_center.corporate_gym_settlements")).rows[0].n).toBe(0);
    await pool.query("UPDATE public.cg_qa_projection_switch SET enabled=true");
    const r=await Promise.all([settle(),settle()]);
    expect(r.map(x=>x.status).sort()).toEqual([200,201]);
    const paid=(await pool.query("SELECT invoice_status,paid_amount::int,remaining_amount::int FROM sport_center.company_invoices WHERE id=$1",[invoice.body.invoiceId])).rows[0];
    expect(paid).toEqual({invoice_status:"partial_paid",paid_amount:60000,remaining_amount:90000});
    const gl=await pool.query("SELECT c.code,l.debit::int,l.credit::int FROM public.accounting_entries e JOIN public.accounting_entry_lines l ON l.entry_id=e.id JOIN public.chart_of_accounts c ON c.id=l.account_id WHERE e.source='bank_reconciliation' AND e.source_id=$1 ORDER BY c.code",[mutation]);
    expect(gl.rows).toEqual([{code:"1-1020-CST",debit:60000,credit:0},{code:"1-1030-CST",debit:0,credit:60000}]);
    await expect(appPool.query("UPDATE public.bank_mutations SET status='unmatched' WHERE id=$1",[mutation])).rejects.toMatchObject({code:"42501"});
    // Simulate expired TOP only for the X904 policy check, then restore
    // authoritative issue/due dates before the next finance transaction.
    await pool.query("UPDATE sport_center.corporate_gym_invoice_bindings SET issued_on=$2::date-1,due_on=$2::date-1 WHERE finance_request_id=$1",[intent.body.id,day]);
    expect((await access(newId)).body).toMatchObject({status:"ack_confirmed",targetGroup:2,eligibility:"suspend"});
    await pool.query("UPDATE sport_center.corporate_gym_invoice_bindings SET issued_on=$2::date,due_on=$2::date WHERE finance_request_id=$1",[intent.body.id,day]);
    // Existing Google Sheet sync identity contract, not a fake import row.
    const config=(await pool.query("INSERT INTO public.bank_sheet_configs(company_id,bank_account_id,tab_name,is_active,last_synced_at,last_sync_status,secret_sheet_id) VALUES(1,1,'mutasidev',false,now(),'ok','QA-secret-not-readable') RETURNING id")).rows[0].id;
    const canonical=createHash("sha256").update([1,1,day,0,9000000,"QA CORPORATE REMAINDER"].join("|"),"utf8").digest("hex");
    const secondMutation=(await pool.query(`INSERT INTO public.bank_mutations(company_id,bank_account_id,transaction_date,description,mutation_key,amount,credit_amount,debit_amount,direction,status,source,sheet_config_id,source_classification,canonical_key)
    VALUES(1,'1',$1,'QA Corporate remainder','QA-CG-BANK-2',90000,90000,0,'IN','unmatched','google_sheet',$2,'actual_bank_mutation',$3) RETURNING id`,[day,config,canonical])).rows[0].id;
    expect((await request(app).post(endpoint+"/settlement-review").set("Authorization",admin).send({mutationId:secondMutation})).status).toBe(400);
    // Fixture proves official manual recovery can keep the source disabled.
    await pool.query("UPDATE public.bank_sheet_configs SET is_active=true,last_sync_status='success' WHERE id=$1",[config]);
    await pool.query("UPDATE public.bank_mutations SET canonical_key='QA-WRONG-KEY' WHERE id=$1",[secondMutation]);
    expect((await request(app).post(endpoint+"/settlement-review").set("Authorization",admin).send({mutationId:secondMutation})).status).toBe(400);
    await pool.query("UPDATE public.bank_mutations SET canonical_key=$1 WHERE id=$2",[canonical,secondMutation]);
    // Exact successful status emitted by existing BizPortal sync.
    expect((await request(app).post(endpoint+"/settlement-review").set("Authorization",admin).send({mutationId:secondMutation})).status).toBe(200);
    await pool.query("UPDATE public.bank_sheet_configs SET is_active=false WHERE id=$1",[config]);
    expect((await request(app).post(endpoint+"/settlement-review").set("Authorization",admin).send({mutationId:secondMutation})).status).toBe(400);
    const proof=(await pool.query("INSERT INTO sport_center.cg_dev_bank_sync_proofs(mutation_id,config_id,bank_account_id,canonical_key,source_row_number,run_id,manifest_sha256) VALUES($1,$2,1,$3,2,gen_random_uuid(),$4) RETURNING id::text",[secondMutation,config,canonical,"a".repeat(64)])).rows[0].id;
    await expect(pool.query("UPDATE sport_center.cg_dev_bank_sync_proofs SET source_row_number=3 WHERE id=$1",[proof])).rejects.toMatchObject({code:"23514"});

    const rr=await request(app).post(endpoint+"/settlement-review").set("Authorization",admin).send({mutationId:secondMutation});
    expect(rr.status).toBe(200);expect(rr.body).toMatchObject({remainingAfter:0,bankSource:"google_sheet",importRowId:null,manualProofId:proof});
    expect((await request(app).post(endpoint+"/settle").set("Authorization",admin).send({mutationId:secondMutation,reviewRevision:rr.body.reviewRevision})).status).toBe(201);
    expect((await pool.query("SELECT invoice_status,paid_amount::int,remaining_amount::int FROM sport_center.company_invoices WHERE id=$1",[invoice.body.invoiceId])).rows[0]).toEqual({invoice_status:"paid",paid_amount:150000,remaining_amount:0});
    const post=await access(newId);expect(post.body).toMatchObject({status:"awaiting_ack",targetGroup:1,eligibility:"eligible_paid"});
    await ack(post.body.commandId,802,1,2,1);
    expect((await access(newId)).body.status).toBe("ack_confirmed");
    expect((await pool.query("SELECT count(*)::int n FROM sport_center.sport_membership_payments")).rows[0].n).toBe(0);
    expect((await pool.query("SELECT count(*)::int n FROM public.bank_mutations")).rows[0].n).toBe(2);
    expect((await pool.query("SELECT count(*)::int n FROM public.bank_mutation_imports")).rows[0].n).toBe(1);
    expect((await pool.query("SELECT bank_source,canonical_key,sheet_config_id,manual_sync_proof_id::text FROM sport_center.corporate_gym_settlements WHERE mutation_id=$1",[secondMutation])).rows[0]).toEqual({bank_source:"google_sheet",canonical_key:canonical,sheet_config_id:config,manual_sync_proof_id:proof});
    expect((await pool.query("SELECT is_active FROM public.bank_sheet_configs WHERE id=$1",[config])).rows[0].is_active).toBe(false);
    expect((await pool.query("SELECT count(*)::int n FROM public.bank_reconciliation_audit WHERE action='CANONICAL_POSTED'")).rows[0].n).toBe(2);
    expect((await pool.query("SELECT count(*)::int n FROM sport_center.company_invoices WHERE company_customer_id=5")).rows[0].n).toBe(1);
    delete process.env.GYM_CORPORATE_X904_COMMANDS_ENABLED;
  });

  test("new corporate employee uses existing deny-first CREATE_USER and cannot activate a disabled account",async()=>{
    const day=String((await pool.query("SELECT (NOW() AT TIME ZONE 'Asia/Jakarta')::date::text AS day")).rows[0].day);
    const month=day.slice(0,7),finish=new Date(Date.UTC(Number(day.slice(0,4)),Number(day.slice(5,7)),0)).toISOString().slice(0,10);
    await pool.query("INSERT INTO sport_center.users(id,name,company_name,role,account_status,account_type,payment_terms_days,allow_monthly_billing,monthly_credit_limit) VALUES(6,'QA Company 3','PT QA 3','customer','active','company',30,true,3000000)");
    await pool.query("UPDATE sport_center.gym_x904_lan_users SET last_seen_snapshot='QA-ENROLL-S1'");
    await pool.query("INSERT INTO sport_center.gym_x904_lan_state VALUES('TDBD234200545','QA-ENROLL-S1',2,now())");
    const c=await request(app).post(root).set("Authorization",admin).send({...proposal,companyId:6,contractNumber:"QA-NEW-ENROLL",startDate:month+"-01",endDate:finish,seatCount:1,ratePerSeat:200000,topDays:30});
    expect(c.status).toBe(201);const base=root+"/"+c.body.id;
    const emp=await request(app).post(base+"/roster").set("Authorization",admin).send({employeeCode:"NEW-DEVICE",employeeName:"QA NEW DEVICE"});
    expect(emp.status).toBe(201);const rid=emp.body.id;
    const rev=(await request(app).get(base+"/credit").set("Authorization",admin)).body.revision;
    expect((await request(app).post(base+"/approve-credit").set("Authorization",admin).send({rosterRevision:rev,graceDays:7,proration:"full_period"})).status).toBe(201);
    const enqueue=(pin:string)=>request(app).post(base+"/enrollment").set("Authorization",admin).send({rosterId:rid,pin});
    expect((await enqueue("803")).status).toBe(400);
    process.env.GYM_CORPORATE_X904_COMMANDS_ENABLED="true";
    expect((await enqueue("801")).status).toBe(400);
    const made=await enqueue("803");expect({status:made.status,body:made.body}).toMatchObject({status:202});
    expect((await enqueue("803")).status).toBe(200);
    const confirm=()=>request(app).post(base+"/enrollment/"+made.body.enrollmentId+"/confirm").set("Authorization",admin);
    expect((await confirm()).status).toBe(400);
    const command=(await pool.query("SELECT command_type,user_pin,payload FROM sport_center.x904_user_commands WHERE command_id=$1",[made.body.commandId])).rows[0];
    expect(command).toMatchObject({command_type:"CREATE_USER",user_pin:"803",payload:{source:"gym_admin_new_member",name:"QA NEW DEVICE",corporateRosterId:rid}});
    await pool.query("UPDATE sport_center.x904_user_commands SET state='completed',completed_at=now()-interval '1 second',result=$2::jsonb WHERE command_id=$1",
     [made.body.commandId,JSON.stringify({readBackConfirmed:true,deviceUid:803,beforeCount:2,afterCount:3})]);
    // ACK alone cannot register user until independent inventory and access snapshot.
    expect((await confirm()).status).toBe(400);
    await pool.query("INSERT INTO sport_center.gym_x904_lan_users VALUES('TDBD234200545','803',803,'QA NEW DEVICE',0,'QA-ENROLL-S2')");
    const users=[{pin:"801",name:"QA CORPORATE OLD",group:2,role:0,enabled:true},{pin:"802",name:"QA CORPORATE NEW",group:1,role:0,enabled:true},{pin:"803",name:"QA NEW DEVICE",group:2,role:0,enabled:false}];
    await pool.query("INSERT INTO sport_center.gym_x904_access_snapshots(device_serial,observed_at,user_count,users) VALUES('TDBD234200545',now(),3,$1::jsonb)",[JSON.stringify(users)]);
    const ready=await confirm();expect(ready.status).toBe(200);expect(ready.body).toMatchObject({rosterId:rid,registered:true,status:"registered_held_group_2",accountEnabled:false});
    expect((await confirm()).body.reused).toBe(true);
    const assignment=(await pool.query("SELECT membership_id,new_enrollment_id FROM sport_center.corporate_gym_device_assignments WHERE roster_id=$1",[rid])).rows[0];
    expect(assignment).toEqual({membership_id:null,new_enrollment_id:made.body.enrollmentId});
    const intent=await request(app).post(base+"/finance-request").set("Authorization",admin).send({rosterRevision:rev,periodMonth:month,grossReservation:200000});
    expect(intent.status).toBe(201);
    const endpoint=base+"/finance-request/"+intent.body.id;
    const review=await request(app).get(endpoint+"/review").set("Authorization",admin);
    expect((await request(app).post(endpoint+"/issue").set("Authorization",admin).send({reviewRevision:review.body.reviewRevision})).status).toBe(201);
    const access=await request(app).post(base+"/roster/"+rid+"/access-review").set("Authorization",admin);
    expect(access.body).toMatchObject({status:"review_required",reason:"ACCOUNT_DISABLED_NEEDS_EXISTING_ENROLLMENT_ENABLE_ACK"});
    expect((await pool.query("SELECT count(*)::int n FROM sport_center.x904_user_commands WHERE user_pin='803'")).rows[0].n).toBe(1);
    await expect(appPool.query("INSERT INTO sport_center.x904_user_commands(device_serial,command_type,user_pin,payload,requested_by,idempotency_key) VALUES('TDBD234200545','ACTIVATE_USER','803','{}',1,'qa-forbidden')")).rejects.toMatchObject({code:"23514"});
    // A fresh independent *synthetic* enabled-account observation permits group
    // activation. This is not an implementation of a physical ENABLE_USER route.
    const newSnapshot=async(group:number,enabled:boolean)=>{
      const observed=users.map(u=>u.pin==="803"?{...u,group,enabled}:u);
      await pool.query("INSERT INTO sport_center.gym_x904_access_snapshots(device_serial,observed_at,user_count,users) VALUES('TDBD234200545',now(),3,$1::jsonb)",[JSON.stringify(observed)]);
    };
    const plan=()=>request(app).post(base+"/roster/"+rid+"/access-review").set("Authorization",admin);
    const claimAllowed=async(commandId:string)=>(await pool.query("SELECT sport_center.cg_claim_allowed($1) AS allowed",[commandId])).rows[0].allowed;
    const claim=async(commandId:string)=>{
      const receipt=(await pool.query("SELECT sport_center.x904_claim_user_command() AS receipt")).rows[0].receipt;
      expect(receipt?.commandId).toBe(commandId);
      return String(receipt.leaseToken);
    };
    const revalidate=async(commandId:string,lease:string)=>(await pool.query("SELECT sport_center.cg_revalidate_claimed_command($1,$2) AS allowed",[commandId,lease])).rows[0].allowed;
    const ack=async(commandId:string,target:number,uid=803)=>{
      await pool.query("UPDATE sport_center.x904_user_commands SET state='completed',completed_at=now()-interval '1 second',result=$2::jsonb WHERE command_id=$1",
        [commandId,JSON.stringify({readBackConfirmed:true,deviceUid:uid,beforeCount:3,afterCount:3,afterGroup:target})]);
    };
    await newSnapshot(2,true);
    const activate=await plan();
    expect(activate.status).toBe(200);
    expect(activate.body).toMatchObject({status:"awaiting_ack",targetGroup:1,eligibility:"eligible_top"});
    const activeId=activate.body.commandId;
    expect(await claimAllowed(activeId)).toBe(true);
    await newSnapshot(2,false);
    expect(await claimAllowed(activeId)).toBe(false);
    await newSnapshot(2,true);
    const activeLease=await claim(activeId);
    expect(await revalidate(activeId,activeLease)).toBe(true);
    expect(await revalidate(activeId,"00000000-0000-4000-8000-000000000001")).toBe(false);
    await newSnapshot(2,false);
    expect(await revalidate(activeId,activeLease)).toBe(false);
    await newSnapshot(2,true);
    expect(await revalidate(activeId,activeLease)).toBe(true);
    // Negative ACK: mismatched UID and no independent group-1 observation.
    await ack(activeId,1,804);
    expect((await plan()).body).toMatchObject({status:"review_required",reason:"PREVIOUS_COMMAND_ACK_OR_SNAPSHOT_REQUIRED"});
    await ack(activeId,1);
    expect((await plan()).body).toMatchObject({status:"review_required",reason:"PREVIOUS_COMMAND_ACK_OR_SNAPSHOT_REQUIRED"});
    await newSnapshot(1,true);
    expect((await plan()).body).toMatchObject({status:"ack_confirmed",targetGroup:1});
    // Date simulation on the disposable DB only: last grace day is inclusive,
    // the next day suspends via the bounded cycle, not a scheduled/physical worker.
    const setDaysLate=(days:number)=>pool.query("UPDATE sport_center.corporate_gym_invoice_bindings SET issued_on=$2::date-$3::int-30,due_on=$2::date-$3::int WHERE finance_request_id=$1",[intent.body.id,day,days]);
    const cycle=()=>request(app).post(root+"/qa/access-cycle").set("Authorization",admin);
    await setDaysLate(7);
    const grace=await cycle();expect(grace.status).toBe(200);
    expect(grace.body.find((x:any)=>x.rosterId===rid)).toMatchObject({status:"ack_confirmed",targetGroup:1,eligibility:"eligible_top"});
    await setDaysLate(8);
    // Test the existing automatic scheduler's one-shot function, NOT its start
    // function or timer. The exact disposable DB guard above is mandatory.
    // These three fixture columns model the existing non-login automation role.
    await pool.query("ALTER TABLE sport_center.users ADD COLUMN registration_source text, ADD COLUMN email text, ADD COLUMN password_hash text");
    await pool.query("INSERT INTO sport_center.users(id,name,role,account_status,account_type,registration_source) VALUES(90,'X904 AUTOMATION SERVICE','customer','inactive','personal','system_x904_automation')");
    const planned=async()=> (await pool.query("SELECT command_id,requested_by,state FROM sport_center.x904_user_commands WHERE user_pin='803' AND command_type='SUSPEND_USER'")).rows;
    const flags=["GYM_X904_AUTOMATIC_COMMANDS_ENABLED","GYM_X904_AUTOMATIC_SCOPE","GYM_X904_AUTOMATIC_ALLOWED_PINS","GYM_X904_AUTOMATIC_REQUESTED_BY"] as const;
    const saved=flags.map(key=>process.env[key]);
    try{
      process.env.GYM_X904_AUTOMATIC_SCOPE="qa_single_pin";
      process.env.GYM_X904_AUTOMATIC_ALLOWED_PINS="803";
      process.env.GYM_X904_AUTOMATIC_REQUESTED_BY="90";
      process.env.GYM_X904_AUTOMATIC_COMMANDS_ENABLED="false";
      await processX904AutomaticCommands();
      expect(await planned()).toHaveLength(0);
      // The opt-in exists only within this disposable Jest process; no live
      // environment, scheduler, VMSC runner, SDK or physical device is started.
      process.env.GYM_X904_AUTOMATIC_COMMANDS_ENABLED="true";
      process.env.GYM_X904_AUTOMATIC_REQUESTED_BY="1";
      await processX904AutomaticCommands();
      expect(await planned()).toHaveLength(0);
      process.env.GYM_X904_AUTOMATIC_REQUESTED_BY="90";
      await processX904AutomaticCommands();
      expect(await planned()).toEqual([expect.objectContaining({requested_by:90,state:"queued"})]);
      await processX904AutomaticCommands();
      expect(await planned()).toHaveLength(1);
    }finally{
      for(const [index,key] of flags.entries()){
        if(saved[index]===undefined)delete process.env[key];
        else process.env[key]=saved[index];
      }
    }
    const overdue=await cycle();expect(overdue.status).toBe(200);
    const suspend=overdue.body.find((x:any)=>x.rosterId===rid);
    expect(suspend).toMatchObject({status:"awaiting_ack",targetGroup:2,commandId:(await planned())[0].command_id});
    expect((await cycle()).body.find((x:any)=>x.rosterId===rid)).toMatchObject({commandId:suspend.commandId,targetGroup:2});
    expect(await claimAllowed(suspend.commandId)).toBe(true);
    const suspendLease=await claim(suspend.commandId);
    expect(await revalidate(suspend.commandId,suspendLease)).toBe(true);
    await setDaysLate(7);
    expect(await revalidate(suspend.commandId,suspendLease)).toBe(false);
    await setDaysLate(8);
    expect(await revalidate(suspend.commandId,suspendLease)).toBe(true);
    await ack(suspend.commandId,2);
    await newSnapshot(2,true);
    expect((await plan()).body).toMatchObject({status:"ack_confirmed",targetGroup:2,eligibility:"suspend"});
    // Restore original invoice dates: no fixture time-travel state leaks into later tests.
    await setDaysLate(-30);
    expect((await pool.query("SELECT count(*)::int n FROM sport_center.sport_membership_payments")).rows[0].n).toBe(0);
    delete process.env.GYM_CORPORATE_X904_COMMANDS_ENABLED;
  });
  test("withholding invoice accepts partial cash but blocks final cash without certificate allocation",async()=>{
    const info=(await pool.query(`SELECT f.contract_id,f.id,b.invoice_id FROM sport_center.corporate_gym_finance_requests f
    JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=f.id JOIN sport_center.company_invoices i ON i.id=b.invoice_id
    WHERE i.pph_amount=10000`)).rows[0];
    expect(info).toBeDefined();
    const ar=async()=> (await pool.query("SELECT company_id,invoice_id,customer_id,sc_corporate_invoice_id,sc_corporate_customer_id,status,gross_amount::int,paid_amount::int,outstanding_amount::int FROM public.ar_subledger WHERE sc_corporate_invoice_id=$1",[info.invoice_id])).rows[0];
    expect(await ar()).toMatchObject({company_id:1,invoice_id:null,customer_id:null,sc_corporate_invoice_id:info.invoice_id,status:"OPEN",gross_amount:111000,paid_amount:0,outstanding_amount:111000});
    expect((await appPool.query("SELECT count(*)::int n FROM public.ar_subledger WHERE notes='sport_center:corporate-gym:v1'")).rows[0].n).toBe(0);
    expect((await appPool.query("UPDATE public.ar_subledger SET paid_amount=1,outstanding_amount=gross_amount-1,status='PARTIAL' WHERE sc_corporate_invoice_id=$1",[info.invoice_id])).rowCount).toBe(0);
    const day=(await pool.query("SELECT (NOW() AT TIME ZONE 'Asia/Jakarta')::date::text AS day")).rows[0].day;
    const ep=root+"/"+info.contract_id+"/finance-request/"+info.id;
    const seed=async(key:string,n:number)=>{
      const raw=(await pool.query("INSERT INTO public.bank_mutation_imports(import_batch_id,unique_key,transaction_date,credit,debit,status) VALUES(101,$1,$2,$3,0,'IMPORTED') RETURNING id",[key,day,n])).rows[0].id;
      return (await pool.query(`INSERT INTO public.bank_mutations(company_id,bank_account_id,transaction_date,description,mutation_key,amount,credit_amount,debit_amount,direction,status,source,import_batch_id,import_row_id,canonical_key)
       VALUES(1,'1',$1,'QA PPh cash',$2,$3,$3,0,'IN','unmatched','bank_import',101,$4,$2) RETURNING id`,[day,key,n,raw])).rows[0].id;
    };
    const mutation=await seed("QA-PPh-PARTIAL",50000);
    const review=await request(app).post(ep+"/settlement-review").set("Authorization",admin).send({mutationId:mutation});
    expect(review.status).toBe(200);expect(review.body).toMatchObject({amount:50000,pph:10000,remainingAfter:51000});
    expect((await request(app).post(ep+"/settle").set("Authorization",admin).send({mutationId:mutation,reviewRevision:review.body.reviewRevision})).status).toBe(201);
    expect(await ar()).toMatchObject({status:"PARTIAL",gross_amount:111000,paid_amount:50000,outstanding_amount:61000});
    expect(await readCorporateGymInvoiceDocument(info.invoice_id)).toMatchObject({cash:50000,withheld:0,cashRemaining:51000,grossRemaining:61000,status:"partial_paid"});
    const aging=await request(app).get(root+"/"+info.contract_id+"/ar-aging").set("Authorization",admin);
    expect(aging.status).toBe(200);expect(aging.body.totals).toMatchObject({gross:"111000",bankCash:"50000",withholding:"0",outstanding:"61000"});
    expect((await request(app).get(root+"/"+info.contract_id+"/ar-aging").set("Authorization",ordinaryAdmin)).status).toBe(403);
    const last=await seed("QA-PPh-REMAINDER",51000);
    expect((await request(app).post(ep+"/settlement-review").set("Authorization",admin).send({mutationId:last})).status).toBe(400);
    expect((await pool.query("SELECT invoice_status,paid_amount::int,remaining_amount::int FROM sport_center.company_invoices WHERE id=$1",[info.invoice_id])).rows[0]).toEqual({invoice_status:"partial_paid",paid_amount:50000,remaining_amount:51000});
    expect((await pool.query("SELECT status,journal_entry_id FROM public.bank_mutations WHERE id=$1",[last])).rows[0]).toEqual({status:"unmatched",journal_entry_id:null});
    const proofPath=ep+"/withholding-proof";
    // Test-only PDF-shaped content, not an official certificate.
    const pdf=Buffer.from("%PDF-1.4\n% SYNTHETIC CORPORATE QA ONLY\n%%EOF\n");
    const input={taxType:"pph23",certificateReference:"QA-PROOF-0001",certificateDate:day,amount:10000,pdfBase64:pdf.toString("base64")};
    expect((await request(app).post(proofPath).set("Authorization",ordinaryAdmin).send(input)).status).toBe(403);
    expect((await request(app).post(proofPath).set("Authorization",admin).send({...input,amount:9999})).status).toBe(400);
    const uploaded=await request(app).post(proofPath).set("Authorization",admin).send(input);
    expect(uploaded.status).toBe(201);expect(uploaded.body).toMatchObject({reviewed:false,allocated:false,amount:10000});
    expect(uploaded.body.pdfBase64).toBeUndefined();
    expect((await request(app).get(proofPath+"/file").set("Authorization",customer)).status).toBe(403);
    expect((await request(app).get(proofPath+"/file").set("Authorization",admin)).status).toBe(200);
    expect((await request(app).post(ep+"/settlement-review").set("Authorization",admin).send({mutationId:last})).status).toBe(400);
    expect((await request(app).post(proofPath+"/confirm").set("Authorization",admin).send({reviewRevision:"stale",confirmOriginal:true})).status).toBe(400);
    expect((await request(app).post(proofPath+"/confirm").set("Authorization",admin).send({reviewRevision:uploaded.body.reviewRevision,confirmOriginal:false})).status).toBe(400);
    expect((await request(app).post(proofPath+"/confirm").set("Authorization",admin).send({reviewRevision:uploaded.body.reviewRevision,confirmOriginal:true})).body.reviewed).toBe(true);
    const finalReview=await request(app).post(ep+"/settlement-review").set("Authorization",admin).send({mutationId:last});
    expect(finalReview.status).toBe(200);expect(finalReview.body.withholding).toMatchObject({amount:10000,taxType:"pph23"});
    const finish=await request(app).post(ep+"/settle").set("Authorization",admin).send({mutationId:last,reviewRevision:finalReview.body.reviewRevision});
    expect(finish.status).toBe(201);expect(finish.body).toMatchObject({paymentStatus:"paid",remainingAmount:0});
    expect((await pool.query("SELECT invoice_status,paid_amount::int,remaining_amount::int FROM sport_center.company_invoices WHERE id=$1",[info.invoice_id])).rows[0]).toEqual({invoice_status:"paid",paid_amount:101000,remaining_amount:0});
    const gl=await pool.query("SELECT c.code,l.debit::int,l.credit::int FROM public.accounting_entries e JOIN public.accounting_entry_lines l ON l.entry_id=e.id JOIN public.chart_of_accounts c ON c.id=l.account_id WHERE e.id=$1 ORDER BY c.code",[finish.body.withholdingEntryId]);
    expect(gl.rows).toEqual([{code:"1-1030-CST",debit:0,credit:10000},{code:"1-1075-CST",debit:10000,credit:0}]);
    expect(await ar()).toMatchObject({status:"PAID",gross_amount:111000,paid_amount:111000,outstanding_amount:0});
    expect(await readCorporateGymInvoiceDocument(info.invoice_id)).toMatchObject({cash:101000,withheld:10000,cashRemaining:0,grossRemaining:0,status:"paid"});
    const finalAging=await request(app).get(root+"/"+info.contract_id+"/ar-aging").set("Authorization",admin);
    expect(finalAging.status).toBe(200);
    expect(finalAging.body.totals).toMatchObject({gross:"111000",bankCash:"101000",withholding:"10000",outstanding:"0"});
    expect((await request(app).get(proofPath).set("Authorization",admin)).body.allocated).toBe(true);
    expect((await pool.query("SELECT count(*)::int n FROM sport_center.corporate_gym_withholding_allocations WHERE finance_request_id=$1",[info.id])).rows[0].n).toBe(1);
    expect((await request(app).post(ep+"/settle").set("Authorization",admin).send({mutationId:last,reviewRevision:finalReview.body.reviewRevision})).status).toBe(200);
    const secure=await pool.query("SELECT has_table_privilege('anon','sport_center.corporate_gym_withholding_documents','SELECT') a,has_table_privilege('authenticated','sport_center.corporate_gym_withholding_documents','SELECT') b,has_table_privilege('sport_center_app','sport_center.corporate_gym_withholding_documents','UPDATE') c");
    expect(secure.rows[0]).toEqual({a:false,b:false,c:false});
  });

  test("finance bridge remains explicit and rejects direct app, cross-company and locked-period writes",async()=>{
    const role=(await appPool.query("SELECT current_user AS actor,pg_has_role(session_user,'sc_cg_finance_dev_v1','SET') AS may_set,pg_has_role(session_user,'sc_cg_finance_dev_v1','USAGE') AS inherited,has_table_privilege(current_user,'public.accounting_entries','SELECT') AS direct")).rows[0];
    expect(role).toEqual({actor:"sc_booking_dev_writer",may_set:true,inherited:false,direct:false});
    await expect(appPool.query("SELECT id FROM public.accounting_entries")).rejects.toMatchObject({code:"42501"});
    await pool.query("INSERT INTO public.financial_periods(company_id,year,month,is_closed) VALUES(2,2031,1,false)");
    const client=await appPool.connect();
    try{
      await client.query("BEGIN");await client.query("SET LOCAL ROLE sc_cg_finance_dev_v1");
      expect((await client.query("SELECT count(*)::int n FROM public.financial_periods WHERE company_id=2")).rows[0].n).toBe(0);
      expect((await client.query("UPDATE public.financial_periods SET is_closed=true WHERE company_id=1")).rowCount).toBe(0);
      await expect(client.query("SELECT secret_sheet_id FROM public.bank_sheet_configs")).rejects.toMatchObject({code:"42501"});
      await client.query("ROLLBACK");
      expect((await client.query("SELECT current_user AS actor")).rows[0].actor).toBe("sc_booking_dev_writer");
    }finally{await client.query("ROLLBACK");client.release();}
  });

  test("BizPortal existing CST finance login reads balanced GL and AR, Diva denied, rollback held after transactions",async()=>{
    const login=new pg.Pool({connectionString:"postgresql://bizportal_finance_cst_login_dev:isolated@127.0.0.1:55473/corporate_gym_isolated"});
    const other=new pg.Pool({connectionString:"postgresql://bizportal_finance_diva_login_dev:isolated@127.0.0.1:55473/corporate_gym_isolated"});
    const unapproved=new pg.Pool({connectionString:"postgresql://sc_unapproved_dev_login:isolated@127.0.0.1:55473/corporate_gym_isolated"});
    try{
      const ar=(await login.query("SELECT invoice_id,gross_amount::int,paid_amount::int,outstanding_amount::int,ar_balance::int,cash_paid::int,withheld::int,verified FROM public.cg_corporate_ar_aging_dev")).rows;
      expect(ar.length).toBeGreaterThan(0);expect(ar.every(r=>r.verified&&r.ar_balance===r.outstanding_amount&&r.cash_paid+r.withheld===r.paid_amount)).toBe(true);
      expect(ar).toContainEqual(expect.objectContaining({gross_amount:111000,withheld:10000,cash_paid:101000,outstanding_amount:0}));
      expect((await login.query("SELECT count(*)::int n FROM public.cg_corporate_gl_dev WHERE source='bank_reconciliation'")).rows[0].n).toBeGreaterThan(0);
      await expect(other.query("SELECT * FROM public.cg_corporate_ar_aging_dev")).rejects.toMatchObject({code:"42501"});
      expect((await unapproved.query("SELECT sport_center.cg_finance_runtime_allowed() AS allowed")).rows[0].allowed).toBe(false);
      await expect(unapproved.query("SET ROLE sc_cg_finance_dev_v1")).rejects.toMatchObject({code:"42501"});
      const c=await pool.connect();
      try{
       await expect(c.query(readFileSync(new URL("../../../migrations/rollback/20261229_corporate_gym_phase9_pre_transaction.sql",import.meta.url),"utf8"))).rejects.toMatchObject({code:"23514"});
       await c.query("ROLLBACK");
      }finally{c.release();}
      expect((await login.query("SELECT count(*)::int n FROM public.cg_corporate_ar_aging_dev")).rows[0].n).toBe(ar.length);
    }finally{await Promise.all([login.end(),other.end(),unapproved.end()]);}
  });

  test("central AR is source-qualified, isolated and cannot be rewritten by legacy finance",async()=>{
    const all=(await pool.query("SELECT company_id,invoice_id,sc_corporate_invoice_id,invoice_number,gross_amount::int,outstanding_amount::int,paid_amount::int,status FROM public.ar_subledger ORDER BY id")).rows;
    const legacy=all.find(r=>r.invoice_number==="QA-BIZPORTAL-LEGACY");
    expect(legacy).toEqual({company_id:1,invoice_id:1,sc_corporate_invoice_id:null,invoice_number:"QA-BIZPORTAL-LEGACY",gross_amount:999,outstanding_amount:999,paid_amount:0,status:"OPEN"});
    const corporate=all.filter(r=>r.sc_corporate_invoice_id!==null);
    expect(corporate.length).toBeGreaterThan(0);
    expect(new Set(corporate.map(r=>r.sc_corporate_invoice_id)).size).toBe(corporate.length);
    expect(corporate.every(r=>r.invoice_id===null&&r.gross_amount===r.paid_amount+r.outstanding_amount)).toBe(true);
    const id=corporate[0].sc_corporate_invoice_id;
    if(id!==1) await pool.query("INSERT INTO public.ar_subledger(company_id,invoice_id,customer_id,invoice_number,gross_amount,outstanding_amount,paid_amount,status) VALUES(1,$1,1,'QA-BIZPORTAL-COLLISION',999,999,0,'OPEN')",[id]);
    expect((await pool.query("SELECT count(*)::int n FROM public.ar_subledger WHERE company_id=1 AND (invoice_id=$1 OR sc_corporate_invoice_id=$1)",[id])).rows[0].n).toBe(2);
    await expect(pool.query("DELETE FROM public.ar_subledger WHERE sc_corporate_invoice_id=$1",[id])).rejects.toMatchObject({code:"23514"});
    await expect(pool.query("UPDATE public.ar_subledger SET invoice_id=1 WHERE sc_corporate_invoice_id=$1",[id])).rejects.toMatchObject({code:"23514"});
    await expect(pool.query("UPDATE public.accounting_entries SET status='draft' WHERE id=(SELECT gl_entry_id FROM public.ar_subledger WHERE sc_corporate_invoice_id=$1)",[id])).rejects.toMatchObject({code:"23514"});
    const scope=(await pool.query("SELECT has_table_privilege('anon','public.ar_subledger','SELECT') a,has_table_privilege('authenticated','public.ar_subledger','SELECT') b,has_table_privilege('sport_center_app','public.ar_subledger','DELETE') c,has_column_privilege('sport_center_app','public.ar_subledger','invoice_id','UPDATE') d")).rows[0];
    expect(scope).toEqual({a:false,b:false,c:false,d:false});
  });

});