import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";

const requireApi=createRequire(new URL("../artifacts/api-server/package.json",import.meta.url));
const {Client}=requireApi("pg");
const url=new URL(process.env.VIS_TEST_DATABASE_URL??"postgres://invalid:invalid@invalid.invalid/invalid");
if(url.hostname!=="127.0.0.1"||url.pathname!=="/vis_ci"||url.username!=="postgres"){
  throw Error("POSTED_886_TEST_DISPOSABLE_LOCALHOST_ONLY");
}
const db=new Client({connectionString:url.toString()});
const migration=readFileSync(new URL("../artifacts/api-server/migrations/20261201_posted_settlement_correction_registry_886.sql",import.meta.url),"utf8");
const correctionValues=["SC886:5738:856",1,5738,7207,856,434462,"2026-11-05","2026-11-04",300000,2100,297900,7208,7209,"CST-OWNER","OTP-OWNER-SIGNED-REFERENCE-TEST"];
const insert=()=>db.query(`INSERT INTO sport_center.posted_settlement_correction_ledger
 (correction_key,company_id,source_settlement_id,source_journal_id,payment_id,bank_mutation_id,
 source_date,target_date,gross_amount,mdr_amount,net_amount,reverse_journal_id,restate_journal_id,owner_actor,owner_approval_reference)
 VALUES($1,$2,$3,$4,$5,$6,$7::date,$8::date,$9,$10,$11,$12,$13,$14,$15)`,correctionValues);

before(async()=>{
 await db.connect();
 await db.query("CREATE SCHEMA IF NOT EXISTS sport_center");
 await db.query("CREATE TABLE IF NOT EXISTS sport_center.sport_payments(id integer PRIMARY KEY)");
 await db.query("CREATE TABLE IF NOT EXISTS sport_center.payment_settlement_batches(id bigint PRIMARY KEY)");
 await db.query("CREATE TABLE IF NOT EXISTS sport_center.accounting_journals(id integer PRIMARY KEY)");
 await db.query("CREATE TABLE IF NOT EXISTS public.bank_mutations(id integer PRIMARY KEY)");
 await db.query("INSERT INTO sport_center.sport_payments(id) VALUES (856),(857) ON CONFLICT DO NOTHING");
 await db.query("INSERT INTO sport_center.payment_settlement_batches(id) VALUES (5738) ON CONFLICT DO NOTHING");
 await db.query("INSERT INTO sport_center.accounting_journals(id) VALUES (7207),(7208),(7209),(7210),(7211) ON CONFLICT DO NOTHING");
 await db.query("INSERT INTO public.bank_mutations(id) VALUES (434462) ON CONFLICT DO NOTHING");
 await db.query(migration);
});
after(async()=>{
 await db.query("DROP TABLE IF EXISTS sport_center.posted_settlement_correction_ledger CASCADE");
 await db.query("DROP FUNCTION IF EXISTS sport_center.guard_posted_settlement_correction_immutable() CASCADE");
 await db.query("DROP TABLE IF EXISTS public.bank_mutations CASCADE");
 await db.query("DROP TABLE IF EXISTS sport_center.payment_settlement_batches CASCADE");
 await db.query("DROP TABLE IF EXISTS sport_center.accounting_journals CASCADE");
 await db.end();
});

test("correction ledger is additive and rollback leaves zero corrections",async()=>{
 await db.query("BEGIN");
 try{
  await insert();
  const row=await db.query("SELECT correction_key,net_amount,mdr_amount,gross_amount FROM sport_center.posted_settlement_correction_ledger");
  assert.equal(row.rows.length,1);
  assert.equal(Number(row.rows[0].gross_amount),Number(row.rows[0].net_amount)+Number(row.rows[0].mdr_amount));
 }finally{await db.query("ROLLBACK")}
 const rows=await db.query("SELECT count(*)::int n FROM sport_center.posted_settlement_correction_ledger");
 assert.equal(rows.rows[0].n,0);
});

test("duplicate payment cannot be corrected twice and old record cannot be rewritten/deleted",async()=>{
 await insert();
 await assert.rejects(insert(),e=>e.code==="23505" || (e.code==="P0001" && String(e.message).includes("JOURNAL_REUSE")));
 await assert.rejects(db.query("UPDATE sport_center.posted_settlement_correction_ledger SET net_amount=1"),e=>e.code==="P0001");
 await assert.rejects(db.query("DELETE FROM sport_center.posted_settlement_correction_ledger"),e=>e.code==="P0001");
});

test("invalid gross/net/MDR and duplicate journal references are rejected",async()=>{
 await assert.rejects(db.query(`INSERT INTO sport_center.posted_settlement_correction_ledger
 (correction_key,company_id,source_settlement_id,source_journal_id,payment_id,bank_mutation_id,source_date,target_date,
 gross_amount,mdr_amount,net_amount,reverse_journal_id,restate_journal_id,owner_actor,owner_approval_reference)
 VALUES('invalid',1,5738,7207,857,434462,'2026-11-05','2026-11-04',300000,2100,300000,7210,7211,'OWNER','approval-reference-123456')`),e=>e.code==="23514");
});


test("prevents cross-role journal reuse between two distinct correction payments",async()=>{
 await assert.rejects(db.query(
   "INSERT INTO sport_center.posted_settlement_correction_ledger "+
   "(correction_key,company_id,source_settlement_id,source_journal_id,payment_id,bank_mutation_id,"+
   "source_date,target_date,gross_amount,mdr_amount,net_amount,reverse_journal_id,restate_journal_id,owner_actor,owner_approval_reference) "+
   "VALUES('SC886:5738:857',1,5738,7207,857,434462,'2026-11-05','2026-11-04',300000,2100,297900,"+
   "7209,7210,'OWNER','approval-reference-cross-role-123456')"
 ),e=>e.code==="P0001"&&String(e.message).includes("POSTED_CORRECTION_JOURNAL_REUSE_FORBIDDEN"));
});
