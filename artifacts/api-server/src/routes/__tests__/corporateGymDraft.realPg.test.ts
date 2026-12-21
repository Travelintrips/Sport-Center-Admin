import { test, expect, beforeAll, afterAll, describe } from "@jest/globals";
import express from "express";
import request from "supertest";
import pg from "pg";
import { readFileSync } from "node:fs";
import { pool as appPool } from "@workspace/db";
import { createToken } from "../../lib/auth";
import router from "../corporateGymDrafts";

const url=process.env.CORPORATE_GYM_ISOLATED_PG;
if (url && (url !== "postgresql://postgres:isolated@127.0.0.1:55473/corporate_gym_isolated" ||
  process.env.SUPABASE_DATABASE_URL_DEV !== "postgresql://sport_center_app:isolated@127.0.0.1:55473/corporate_gym_isolated" ||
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
  beforeAll(async()=>{
    if((await pool.query("SELECT to_regnamespace('sport_center') AS existing")).rows[0].existing) throw Error("Database must be empty");
    await pool.query(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE sport_center_app LOGIN PASSWORD 'isolated' NOSUPERUSER NOBYPASSRLS;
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
  });
  afterAll(async()=>{await appPool.end();await pool.end();});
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
    expect(await counts()).toEqual({...before,bindings:1,receipts:1,entries:1,projection:3,invoices:2,local:1});
    const invoice=(await pool.query("SELECT invoice_number,invoice_status,status,grand_total::int,net_amount::int,paid_amount::int,remaining_amount::int FROM sport_center.company_invoices WHERE id=$1",[receipt.invoiceId])).rows[0];
    expect(invoice).toEqual({invoice_number:receipt.invoiceNumber,invoice_status:"unpaid",status:"unpaid",grand_total:111000,net_amount:101000,paid_amount:0,remaining_amount:101000});
    const ar=(await pool.query(`SELECT e.status,e.entry_status,e.total_debit::int,e.total_credit::int,sum(l.debit)::int debit,sum(l.credit)::int credit
      FROM public.accounting_entries e JOIN public.accounting_entry_lines l ON l.entry_id=e.id WHERE e.id=$1 GROUP BY e.id`,[receipt.entryId])).rows[0];
    expect(ar).toEqual({status:"posted",entry_status:"POSTED",total_debit:111000,total_credit:111000,debit:111000,credit:111000});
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
});
