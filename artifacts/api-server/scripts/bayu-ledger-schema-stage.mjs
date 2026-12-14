// Narrow, disposable-only ledger posting stage using real schema object names.
// Not an application write route, not bank matching or authorization.
const check=(ok,code)=>{if(!ok)throw Error('BAYU_SCHEMA_'+code)};
const exactly=(actual,expected)=>JSON.stringify(actual)===JSON.stringify(expected);
const scLines=rows=>rows.map(x=>[x.account_code,x.line_type,Number(x.amount)]).sort();
const pubLines=rows=>rows.map(x=>[x.account_id,Number(x.debit),Number(x.credit)]).sort();
const scExpected=[['1-1024-CST','debit',300000],['2-1020-CST','credit',29729.73],['4-1017-CST','credit',270270.27]].sort();
const publicExpected=[[49109,0,29730],[72354,0,270270],[75590,300000,0]].sort();
export async function postBayuLedgerStageOnIsolatedPg(client) {
 check(process.env.NODE_ENV==='test','TEST_ONLY');
 const identity=await client.query("SELECT current_database() db,to_regclass('sport_center.bayu_schema_qa_marker') IS NOT NULL marker");
 check(identity.rows[0]?.db==='bayu_schema_ci'&&identity.rows[0]?.marker===true,'DATABASE_ONLY');
 await client.query('BEGIN');
 try{
  await client.query("SET LOCAL lock_timeout='4s'");
  await client.query("SELECT pg_advisory_xact_lock(hashtext('bayu-80-schema-stage-qa'))");
  const s=(await client.query("SELECT * FROM sport_center.accounting_journals WHERE id=1128 FOR UPDATE")).rows[0];
  const entries=(await client.query("SELECT * FROM public.accounting_entries WHERE id IN (33443,33462) ORDER BY id FOR UPDATE")).rows;
  check(s?.status==='posted'&&s.payment_id===540&&s.booking_id===791&&!s.is_reversal&&Number(s.debit_amount)===300000&&Number(s.credit_revenue_amount)===270270.27&&Number(s.credit_ppn_amount)===29729.73,'SC_SOURCE');
  check(entries.length===2&&entries.every((e,i)=>e.id===[33443,33462][i]&&e.source_id===[530,540][i]&&e.status==='posted'&&e.journal_id===8194&&e.company_id===s.company_id&&!e.is_voided&&!e.is_reversed&&Number(e.total_debit)===300000&&Number(e.total_credit)===300000),'PUBLIC_SOURCE');
  const originalSc=(await client.query("SELECT * FROM sport_center.accounting_journal_lines WHERE journal_id=1128 ORDER BY id FOR UPDATE")).rows;
  const originalPublic=(await client.query("SELECT * FROM public.accounting_entry_lines WHERE entry_id=33462 ORDER BY id FOR UPDATE")).rows;
  const valid=(await client.query("SELECT * FROM public.accounting_entry_lines WHERE entry_id=33443 ORDER BY id FOR UPDATE")).rows;
  check(exactly(scLines(originalSc),scExpected)&&exactly(pubLines(originalPublic),publicExpected)&&exactly(pubLines(valid),publicExpected),'SOURCE_LINES');
  const count=(await client.query("SELECT (SELECT count(*) FROM sport_center.accounting_journals WHERE reversal_of_id=1128)::int sc,(SELECT count(*) FROM public.accounting_entries WHERE source='historical_duplicate_reversal' AND source_id=33462 AND company_id=$1)::int pub",[s.company_id])).rows[0];
  check(count.sc===0&&count.pub===0,'REPLAY');
  // A new adjustment is posted into the synthetic open period, not silently
  // backdated. Production date, review, linking and tax policy remain pending.
  const day='2026-12-14';
  const a=(await client.query(`INSERT INTO sport_center.accounting_journals
   (booking_id,payment_id,company_id,order_number,journal_type,status,debit_account,debit_amount,
   credit_revenue_account,credit_revenue_amount,credit_ppn_account,credit_ppn_amount,journal_date,is_reversal,reversal_of_id,notes)
   VALUES($1,$2,$3,$4,'reversal','draft',$5,$6,$7,$8,$9,$10,$11,true,$12,'QA duplicate correction')
   RETURNING id`,[s.booking_id,s.payment_id,s.company_id,s.order_number,s.debit_account,s.debit_amount,
   s.credit_revenue_account,s.credit_revenue_amount,s.credit_ppn_account,s.credit_ppn_amount,day,s.id])).rows[0].id;
  await client.query(`INSERT INTO sport_center.accounting_journal_lines(journal_id,line_type,account_code,account_name,amount,description)
   SELECT $1,CASE line_type WHEN 'debit' THEN 'credit' ELSE 'debit' END,account_code,account_name,amount,'QA reversal'
   FROM sport_center.accounting_journal_lines WHERE journal_id=1128`,[a]);
  const ref='QA-BAYU-80-ENTRY-33462';
  const b=(await client.query(`INSERT INTO public.accounting_entries
   (entry_number,journal_id,date,ref,description,status,entry_status,source,source_id,total_debit,total_credit,company_id,created_by_id,correlation_id)
   VALUES($1,8194,$2::date,$1,'QA duplicate correction','draft','DRAFT','historical_duplicate_reversal',33462,300000,300000,$3,'qa-only',$1)
   RETURNING id`,[ref,day,s.company_id])).rows[0].id;
  await client.query(`INSERT INTO public.accounting_entry_lines(entry_id,account_id,description,debit,credit,company_id,source_module,source_table,source_id)
   SELECT $1,account_id,'QA reversal',credit,debit,company_id,'bayu_qa','accounting_entries',33462
   FROM public.accounting_entry_lines WHERE entry_id=33462`,[b]);
  const reversedSc=(await client.query("SELECT * FROM sport_center.accounting_journal_lines WHERE journal_id=$1",[a])).rows;
  const reversedPublic=(await client.query("SELECT * FROM public.accounting_entry_lines WHERE entry_id=$1",[b])).rows;
  const projected=(await client.query("SELECT account_id,debit,credit FROM public.fleet_ledger_entries WHERE company_id=$1 AND source_type='historical_duplicate_reversal' AND source_id=33462 AND source_ref=$2",[s.company_id,ref])).rows;
  const scReverse=scExpected.map(([c,d,n])=>[c,d==='debit'?'credit':'debit',n]).sort();
  const pubReverse=publicExpected.map(([c,d,k])=>[c,k,d]).sort();
  check(exactly(scLines(reversedSc),scReverse)&&exactly(pubLines(reversedPublic),pubReverse),'REVERSAL_LINES');
  // The real projection trigger catches failures and emits warnings. Refuse
  // to commit a journal if the three actual projected lines aren't present.
  check(exactly(pubLines(projected),pubReverse),'PROJECTION_INCOMPLETE');
  check((await client.query("UPDATE sport_center.accounting_journals SET status='posted' WHERE id=$1 AND status='draft'",[a])).rowCount===1,'SC_POST');
  check((await client.query("UPDATE public.accounting_entries SET status='posted',entry_status='POSTED',posted_at=NOW() WHERE id=$1 AND status='draft'",[b])).rowCount===1,'PUBLIC_POST');
  const unchanged=(await client.query("SELECT * FROM public.accounting_entry_lines WHERE entry_id=33443 ORDER BY id")).rows;
  const headers=(await client.query("SELECT * FROM public.accounting_entries WHERE id IN (33443,33462) ORDER BY id")).rows;
  check(exactly(unchanged,valid)&&exactly(headers,entries),'SOURCE_MODIFIED');
  await client.query('COMMIT');
  return {sportReversalId:a,publicReversalId:b};
 }catch(e){await client.query('ROLLBACK');throw e}
}
