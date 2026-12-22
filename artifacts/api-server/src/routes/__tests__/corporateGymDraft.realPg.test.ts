import { test, expect, beforeAll, afterAll, describe } from "@jest/globals";
import express from "express";
import request from "supertest";
import pg from "pg";
import { readFileSync } from "node:fs";
import { pool as appPool } from "@workspace/db";
import { createToken } from "../../lib/auth";
import router from "../corporateGymDrafts";
import { assertCorporateOpsRole } from "../../lib/corporateOpsRole";
import createCorporateOpsApp from "../../corporateOpsStagingApp";

const url=process.env.CORPORATE_GYM_ISOLATED_PG;
if (url && (url !== "postgresql://postgres:isolated@127.0.0.1:55473/corporate_gym_isolated" ||
  process.env.SUPABASE_DATABASE_URL_DEV !== "postgresql://sc_corporate_ops_dev:isolated@127.0.0.1:55473/corporate_gym_isolated" ||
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
  const admin="Bearer "+createToken(1,"super_admin");
  const customer="Bearer "+createToken(3,"customer");
  const root="/corporate-gym/drafts";
  let id=0,old=0;
  const proposal={companyId:2,contractNumber:"QA-001",startDate:"2027-01-01",endDate:"2027-03-31",seatCount:2,ratePerSeat:250000,topDays:30,billingCycle:"monthly"};
  beforeAll(async()=>{
    if((await pool.query("SELECT to_regnamespace('sport_center') AS existing")).rows[0].existing) throw Error("Database must be empty");
    await pool.query(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
      CREATE ROLE sport_center_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
      CREATE SCHEMA sport_center; GRANT USAGE ON SCHEMA sport_center TO sport_center_app,anon,authenticated;
      CREATE TYPE sport_center.user_role AS ENUM ('admin','super_admin','admin_booking','finance','staff','customer','tenant','ap2_employee');
      CREATE TYPE sport_center.user_account_type AS ENUM ('personal','company');
      CREATE TABLE sport_center.users(id int PRIMARY KEY,name text,company_name text,role sport_center.user_role,account_status text,account_type sport_center.user_account_type,payment_terms_days int,private_field text DEFAULT 'private');
      INSERT INTO sport_center.users(id,name,company_name,role,account_status,account_type,payment_terms_days) VALUES (1,'QA Super Admin',null,'super_admin','active','personal',0),(2,'QA Company','PT QA','customer','active','company',30),(3,'QA Customer',null,'customer','active','personal',0);
      CREATE TABLE sport_center.sport_memberships(id int PRIMARY KEY,name text); INSERT INTO sport_center.sport_memberships VALUES(10,'QA A'),(11,'QA B'),(12,'QA C');
      CREATE TABLE sport_center.gym_x904_member_mapping(membership_id int,status text,device_serial text); INSERT INTO sport_center.gym_x904_member_mapping VALUES(10,'verified','TDBD234200545'),(11,'verified','OTHER');
      CREATE TABLE sport_center.x904_user_commands(id int); CREATE TABLE sport_center.sport_membership_payments(id int); CREATE TABLE sport_center.company_invoices(id int);
      ALTER TABLE sport_center.users ENABLE ROW LEVEL SECURITY;
      ALTER TABLE sport_center.sport_memberships ENABLE ROW LEVEL SECURITY;
      ALTER TABLE sport_center.gym_x904_member_mapping ENABLE ROW LEVEL SECURITY;
      CREATE POLICY existing_users ON sport_center.users TO sport_center_app USING(true);
      CREATE POLICY existing_members ON sport_center.sport_memberships TO sport_center_app USING(true);
      CREATE POLICY existing_mapping ON sport_center.gym_x904_member_mapping TO sport_center_app USING(true);
      GRANT SELECT ON sport_center.users,sport_center.sport_memberships,sport_center.gym_x904_member_mapping TO sport_center_app;
      GRANT INSERT ON sport_center.x904_user_commands,sport_center.company_invoices TO sport_center_app;`);
    await pool.query(readFileSync(new URL("../../../migrations/20261221_corporate_gym_draft.sql",import.meta.url),"utf8"));
  });
  afterAll(async()=>{await appPool.end();await pool.end();});
  test("empty-only rollback and reapply are compatible with the existing schema", async()=>{
    const rollback=readFileSync(new URL("../../../migrations/rollback/20261221_corporate_gym_ops_empty_only.sql",import.meta.url),"utf8");
    await pool.query(rollback);
    expect((await pool.query("SELECT to_regclass('sport_center.corporate_gym_contract_drafts') AS name")).rows[0].name).toBeNull();
    await pool.query(readFileSync(new URL("../../../migrations/20261221_corporate_gym_draft.sql",import.meta.url),"utf8"));
    await pool.query("ALTER ROLE sc_corporate_ops_dev LOGIN PASSWORD 'isolated'");
  });
  test("dedicated writer has effective least privilege and minimal ingress",async()=>{
    await expect(assertCorporateOpsRole(appPool)).resolves.toBeUndefined();
    // Supabase postgres is CREATEROLE but not superuser: PG17 creates an admin-only grant.
    await pool.query("GRANT sc_corporate_ops_dev TO postgres WITH ADMIN TRUE, INHERIT FALSE, SET FALSE");
    await expect(assertCorporateOpsRole(appPool)).resolves.toBeUndefined();
    await pool.query("GRANT sc_corporate_ops_dev TO sport_center_app WITH INHERIT TRUE, SET TRUE");
    try { await expect(assertCorporateOpsRole(appPool)).rejects.toThrow("CORPORATE_OPS_DATABASE_ROLE_UNSAFE"); }
    finally { await pool.query("REVOKE sc_corporate_ops_dev FROM sport_center_app"); }
    const actual=createCorporateOpsApp();
    expect((await request(actual).get("/api/health")).body.mode).toBe("corporate_ops");
    expect((await request(actual).post("/api/auth/admin-login").send({})).status).toBe(404);
    expect((await request(actual).get("/api/corporate-gym/drafts/companies").set("Authorization",admin)).status).toBe(200);
    for(const statement of [
      "SELECT private_field FROM sport_center.users",
      "INSERT INTO sport_center.x904_user_commands VALUES (1)",
      "INSERT INTO sport_center.company_invoices VALUES (1)",
      "UPDATE sport_center.sport_memberships SET name='denied'",
      "DELETE FROM sport_center.corporate_gym_roster_drafts",
      "UPDATE sport_center.corporate_gym_contract_drafts SET seat_count=3",
      "SET ROLE sport_center_app"
    ]) await expect(appPool.query(statement)).rejects.toMatchObject({code:"42501"});
    await pool.query("GRANT INSERT ON sport_center.x904_user_commands TO sc_corporate_ops_dev");
    try { await expect(assertCorporateOpsRole(appPool)).rejects.toThrow("CORPORATE_OPS_DATABASE_ROLE_UNSAFE"); }
    finally { await pool.query("REVOKE INSERT ON sport_center.x904_user_commands FROM sc_corporate_ops_dev"); }
    await expect(assertCorporateOpsRole(appPool)).resolves.toBeUndefined();
    await pool.query("GRANT SELECT(private_field) ON sport_center.users TO sc_corporate_ops_dev");
    try { await expect(assertCorporateOpsRole(appPool)).rejects.toThrow("CORPORATE_OPS_DATABASE_ROLE_UNSAFE"); }
    finally { await pool.query("REVOKE SELECT(private_field) ON sport_center.users FROM sc_corporate_ops_dev"); }
    await expect(assertCorporateOpsRole(appPool)).resolves.toBeUndefined();
  });
  test("actual DEV enum: anonymous, customer and stale owner token refused; super admin can list company",async()=>{
    expect((await request(app).get(root).set("Authorization","Bearer "+createToken(1,"owner"))).status).toBe(401);
    expect((await request(app).get(root)).status).toBe(401);
    expect((await request(app).get(root).set("Authorization",customer)).status).toBe(401);
    const r=await request(app).get(root+"/companies").set("Authorization",admin);
    expect(r.status).toBe(200);expect(r.body).toEqual([{id:2,name:"PT QA",payment_terms_days:30}]);
  });
  test("finance, enrollment and device actions do not exist",async()=>{
    for(const action of ["approve-credit","finance-request","issue","settlement","access","enroll","replacement-request","suspend"]) {
      expect((await request(app).post(root+"/1/"+action).set("Authorization",admin).send({})).status).toBe(404);
    }
    process.env.GYM_CORPORATE_DRAFT_ENABLED="false";
    try { expect((await request(app).get(root).set("Authorization",admin)).status).toBe(404); }
    finally { process.env.GYM_CORPORATE_DRAFT_ENABLED="true"; }
    const saved=process.env.CORPORATE_GYM_ISOLATED_PG;
    delete process.env.CORPORATE_GYM_ISOLATED_PG;
    try { expect((await request(app).get(root).set("Authorization",admin)).status).toBe(404); }
    finally { process.env.CORPORATE_GYM_ISOLATED_PG=saved; }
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
    const r=await request(app).post(root+"/"+id+"/invoice-preview").set("Authorization",admin).send({invoiceDate:"2027-01-01",periodMonth:"2027-01"});
    expect(r.status).toBe(200);expect(r.body.subtotalBeforeTax).toBe(500000);expect(r.body.dueDate).toBe("2027-01-31");expect(r.body.roster).toHaveLength(2);expect(r.body.paymentStatus).toBe("not_issued");expect(r.body.accessStatus).toBe("not_authorized");
    const history=await request(app).get(path).set("Authorization",admin);expect(history.body).toHaveLength(3);expect(history.body.find((x:any)=>x.id===old).replaced_at).not.toBeNull();
  });
  test("client RLS and no machine or financial side effects", async()=>{
    const result=await pool.query(`SELECT
      has_table_privilege('anon','sport_center.corporate_gym_roster_drafts','SELECT') AS anon_read,
      has_table_privilege('authenticated','sport_center.corporate_gym_contract_drafts','INSERT') AS client_insert,
      has_table_privilege('service_role','sport_center.corporate_gym_roster_drafts','SELECT') AS service_read,
      has_table_privilege('sport_center_app','sport_center.corporate_gym_roster_drafts','DELETE') AS app_delete,
      (SELECT count(*)::int FROM sport_center.x904_user_commands) AS commands,
      (SELECT count(*)::int FROM sport_center.sport_membership_payments) AS payments,
      (SELECT count(*)::int FROM sport_center.company_invoices) AS invoices,
      (SELECT count(*)::int FROM sport_center.corporate_gym_draft_audit) AS audits`);
    expect(result.rows[0]).toEqual({anon_read:false,client_insert:false,service_read:false,app_delete:false,commands:0,payments:0,invoices:0,audits:4});
  });
  test("rollback refuses to remove persisted operator data",async()=>{
    const client=await pool.connect();
    try{
      await expect(client.query(readFileSync(new URL("../../../migrations/rollback/20261221_corporate_gym_ops_empty_only.sql",import.meta.url),"utf8"))).rejects.toThrow("CORPORATE_GYM_OPS_ROLLBACK_REFUSED_NONEMPTY");
      await client.query("ROLLBACK");
      expect((await client.query("SELECT count(*)::int AS n FROM sport_center.corporate_gym_contract_drafts")).rows[0].n).toBe(1);
    }finally{await client.query("ROLLBACK");client.release();}
  });
});
