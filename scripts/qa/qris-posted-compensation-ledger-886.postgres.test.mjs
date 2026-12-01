import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { planQrisDateCompensation } from "./qris-posted-compensation-ledger-886.mjs";
const requireApi = createRequire(new URL("../../artifacts/api-server/package.json", import.meta.url));
const { Client } = requireApi("pg");
const url = new URL(process.env.VIS_TEST_DATABASE_URL || "postgres://x:x@invalid.invalid/invalid");
if (url.hostname !== "127.0.0.1" || url.pathname !== "/vis_ci" || url.username !== "postgres") {
  throw new Error("QRIS_886_DISPOSABLE_POSTGRES_REQUIRED");
}
const client = new Client({ connectionString: url.toString() });
const plan = planQrisDateCompensation({
 correctionPlan: {status:"PRECHECK_ONLY_POSTED_LEDGER_IMMUTABLE",permittedToWrite:false,
   originalJournalId:7207,originalBatchId:5738,affectedPaymentId:856,
   sourceSettlementDate:"2026-11-05",correctSettlementDate:"2026-11-04",
   removeFromWrongDatePreview:{gross:300000,mdr:2100,net:297900},
   retainedPostedCohort:{gross:630000,mdr:4200,net:625800}},
 bankAccountCode:"1-1023-CST",mdrAccountCode:"5-3050-CST",clearingAccountCode:"1-1024-CST",
 journalLines:[
  {accountCode:"1-1023-CST",lineType:"debit",amount:923700},
  {accountCode:"5-3050-CST",lineType:"debit",amount:6300},
  {accountCode:"1-1024-CST",lineType:"credit",amount:930000},
 ],
});
async function insert(key) {
 await client.query("INSERT INTO qa886.requests(key) VALUES($1)",[key]);
 for (const e of plan.entries) for (const l of e.lines)
   await client.query("INSERT INTO qa886.lines(key,kind,day,account,type,amount) VALUES($1,$2,$3,$4,$5,$6)",
     [key,e.kind,e.date,l.accountCode,l.lineType,l.amount]);
}
before(async()=>{
 await client.connect();
 await client.query("CREATE SCHEMA qa886");
 await client.query("CREATE TABLE qa886.requests(key text PRIMARY KEY)");
 await client.query("CREATE TABLE qa886.lines(id bigserial PRIMARY KEY,key text NOT NULL REFERENCES qa886.requests(key),kind text NOT NULL,day date NOT NULL,account text NOT NULL,type text NOT NULL CHECK(type IN ('debit','credit')),amount numeric NOT NULL CHECK(amount>0))");
});
after(async()=>{ await client.query("DROP SCHEMA IF EXISTS qa886 CASCADE"); await client.end(); });
test("balanced pair is atomically rolled back on disposable PostgreSQL",async()=>{
 await client.query("BEGIN");
 try {
  await insert("SC886:5738:856");
  const r=await client.query("SELECT day::text AS day,SUM(amount) FILTER(WHERE type='debit') AS debit,SUM(amount) FILTER(WHERE type='credit') AS credit FROM qa886.lines GROUP BY day ORDER BY day");
  assert.deepEqual(r.rows.map(x=>[x.day,Number(x.debit),Number(x.credit)]),[["2026-11-04",300000,300000],["2026-11-05",300000,300000]]);
 } finally { await client.query("ROLLBACK"); }
 const r=await client.query("SELECT count(*)::int AS n FROM qa886.lines");
 assert.equal(r.rows[0].n,0);
});
test("unique idempotency key refuses duplicate six-line journal pair",async()=>{
 await client.query("BEGIN");
 try{ await insert("SC886:5738:856"); await client.query("COMMIT"); }
 catch(e){await client.query("ROLLBACK");throw e;}
 await client.query("BEGIN");
 await assert.rejects(insert("SC886:5738:856"),e=>e.code==="23505");
 await client.query("ROLLBACK");
 const r=await client.query("SELECT count(*)::int AS n FROM qa886.lines");
 assert.equal(r.rows[0].n,6);
});
