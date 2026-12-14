import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {postBayuLedgerStageOnIsolatedPg} from './bayu-ledger-schema-stage.mjs';
const uri=new URL(process.env.BAYU_SCHEMA_QA_PG_URL??'postgresql://invalid@invalid.invalid/invalid');
if(process.env.NODE_ENV!=='test'||uri.hostname!=='127.0.0.1'||uri.port!=='55487'||uri.pathname!=='/bayu_schema_ci'||uri.username!=='postgres')throw Error('QA_LOCALHOST_ONLY');
const pool=new pg.Pool({connectionString:uri.toString(),max:2});
const run=async()=>{const c=await pool.connect();try{return await postBayuLedgerStageOnIsolatedPg(c)}finally{c.release()}};
const q=(s,p)=>pool.query(s,p);
const snapshot=async()=>{
 const result={};
 for(const t of ['sport_center.accounting_journals','sport_center.accounting_journal_lines','public.accounting_entries','public.accounting_entry_lines','public.fleet_ledger_entries']){
  result[t]=(await q(`SELECT to_jsonb(t) AS r FROM ${t} t ORDER BY to_jsonb(t)::text`)).rows;
 }
 return result;
};
test('actual-name ledger stage uses catalog guards, draft posting, projection readback and replay refusal',async()=>{
 try{
  await q(`INSERT INTO sport_center.sport_bookings VALUES(791);
   INSERT INTO sport_center.sport_payments VALUES(540);
   INSERT INTO public.accounting_journals(id,code,name,type,company_id) VALUES(8194,'QA','QA','general',5);
   INSERT INTO public.chart_of_accounts(id,code,name,type,company_id) VALUES
    (49109,'2-1020-CST','Tax','liability',5),(72354,'4-1017-CST','Revenue','revenue',5),(75590,'1-1024-CST','Clearing','asset',5);
   INSERT INTO public.financial_periods(company_id,month,year,is_closed,override_allowed) VALUES(5,12,2026,false,false);
   INSERT INTO sport_center.accounting_journals(id,booking_id,payment_id,company_id,order_number,journal_type,status,debit_amount,credit_revenue_amount,credit_ppn_amount,journal_date,is_reversal)
    VALUES(1128,791,540,5,'QA-MBP-51','payment','draft',300000,270270.27,29729.73,'2026-09-08',false);
   INSERT INTO sport_center.accounting_journal_lines(journal_id,line_type,account_code,account_name,amount) VALUES
    (1128,'debit','1-1024-CST','Clearing',300000),(1128,'credit','4-1017-CST','Revenue',270270.27),(1128,'credit','2-1020-CST','Tax',29729.73);
   UPDATE sport_center.accounting_journals SET status='posted' WHERE id=1128;
   INSERT INTO public.accounting_entries(id,entry_number,journal_id,date,ref,status,entry_status,source,source_id,total_debit,total_credit,company_id,created_by_id)
    VALUES(33443,'QA46',8194,'2026-09-08','QA46','draft','DRAFT','sport_center_payment',530,300000,300000,5,'qa-only'),
          (33462,'QA51',8194,'2026-09-08','QA51','draft','DRAFT','sport_center_payment',540,300000,300000,5,'qa-only');
   INSERT INTO public.accounting_entry_lines(entry_id,account_id,debit,credit,company_id)
    SELECT e.id,l.a,l.d,l.c,5 FROM public.accounting_entries e CROSS JOIN(VALUES(49109,0,29730),(72354,0,270270),(75590,300000,0))l(a,d,c);
   UPDATE public.accounting_entries SET status='posted',entry_status='POSTED' WHERE id IN(33443,33462);
   SELECT setval(pg_get_serial_sequence('sport_center.accounting_journals','id'),1128);
   SELECT setval(pg_get_serial_sequence('public.accounting_entries','id'),33462);`);
  const initial=await snapshot();
  await assert.rejects(q("UPDATE sport_center.accounting_journal_lines SET amount=0 WHERE journal_id=1128"),/POSTED_ACCOUNTING_JOURNAL_LINES_IMMUTABLE/);
  await assert.rejects(q("UPDATE public.accounting_entry_lines SET credit=0 WHERE entry_id=33443"),/IMMUTABILITY_VIOLATION/);
  await q("UPDATE public.financial_periods SET is_closed=true WHERE company_id=5 AND month=12");
  await assert.rejects(run(),/PERIOD_LOCKED|PERIOD LOCK VIOLATION/);
  assert.deepEqual(await snapshot(),initial);
  await q("UPDATE public.financial_periods SET is_closed=false WHERE company_id=5 AND month=12");
  console.log('PASS_BAYU_ACTUAL_SCHEMA_PERIOD_LOCK_AND_IMMUTABILITY');
  // A downstream projection failure is swallowed by the original trigger.
  // The executor must catch the missing projection through readback.
  await q(`CREATE FUNCTION public.qa_reject_projection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'QA_PROJECTION_BLOCK'; END $$;
   CREATE TRIGGER qa_reject_projection BEFORE INSERT ON public.fleet_ledger_entries FOR EACH ROW EXECUTE FUNCTION public.qa_reject_projection()`);
  try{
   await assert.rejects(run(),/BAYU_SCHEMA_PROJECTION_INCOMPLETE/);
   assert.deepEqual(await snapshot(),initial);
  }finally{await q('DROP TRIGGER qa_reject_projection ON public.fleet_ledger_entries; DROP FUNCTION public.qa_reject_projection()')}
  console.log('PASS_BAYU_ACTUAL_SCHEMA_PROJECTION_FAILURE_ROLLBACK');
  const result=await run();
  assert.ok(result.sportReversalId>1128&&result.publicReversalId>33462);
  const r=await q("SELECT (SELECT status FROM sport_center.accounting_journals WHERE id=$1) sc,(SELECT status FROM public.accounting_entries WHERE id=$2) pub",[result.sportReversalId,result.publicReversalId]);
  assert.deepEqual(r.rows[0],{sc:'posted',pub:'posted'});
  const final=await snapshot();
  await assert.rejects(run(),/BAYU_SCHEMA_REPLAY/);
  assert.deepEqual(await snapshot(),final);
  console.log('PASS_BAYU_ACTUAL_SCHEMA_DRAFT_POST_AND_REPLAY');
 }finally{await pool.end()}
});
