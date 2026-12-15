// Narrow, disposable-only correction stage using real schema object names.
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
  const member=(await client.query("SELECT * FROM sport_center.sport_memberships WHERE id=80 FOR UPDATE")).rows[0];
  const history=(await client.query("SELECT * FROM sport_center.sport_membership_payments WHERE membership_id=80 ORDER BY id FOR UPDATE")).rows;
  const bookings=(await client.query("SELECT * FROM sport_center.sport_bookings WHERE membership_id=80 ORDER BY membership_payment_id FOR UPDATE")).rows;
  const payments=(await client.query("SELECT * FROM sport_center.sport_payments WHERE source_membership_payment_id IN (36,46,51,75,138) ORDER BY source_membership_payment_id FOR UPDATE")).rows;
  const expectedPeriods=[
   [36,'2026-08-03','2026-09-03'],[46,'2026-09-08','2026-10-08'],
   [51,'2026-10-09','2026-11-09'],[75,'2026-11-10','2026-12-10'],[138,'2026-12-11','2027-01-11']
  ];
  check(member?.start_date==='2026-12-11'&&member?.end_date==='2027-01-11'&&member.status==='active','MEMBERSHIP_SOURCE');
  check(exactly(history.map(p=>[p.id,p.period_start,p.period_end]),expectedPeriods)&&history.every(p=>p.status==='confirmed'&&Number(p.amount)===300000&&p.payment_proof_url&&p.confirmed_at)&&history.slice(0,4).every(p=>p.payment_date===null)&&history[4].payment_date==='2026-12-15','MEMBERSHIP_HISTORY_SOURCE');
  check(bookings.length===5&&bookings.every((b,i)=>b.membership_payment_id===expectedPeriods[i][0]&&b.booking_date===(i===3?'2026-10-05':expectedPeriods[i][1])&&b.status==='confirmed')&&bookings[2].id===791&&bookings[3].id===1347&&bookings[4].id===1890,'BOOKING_SOURCE');
  check(payments.length===5&&payments.every((p,i)=>p.source_membership_payment_id===expectedPeriods[i][0]&&p.booking_id===bookings[i].id&&Number(p.amount)===300000&&p.status==='confirmed')&&payments[1].id===530&&payments[2].id===540&&payments[2].settlement_status==='unsettled'&&payments[3].id===731&&payments[3].settlement_status==='settled'&&payments[4].id===926&&payments[4].settlement_status==='unsettled','CANONICAL_PAYMENT_SOURCE');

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
  // The fixture models the desired membership transition without changing
  // cash or creating a new payment. Live canonical/public void transitions
  // still require catalog-verified trigger handling and release approval.
  check((await client.query("UPDATE sport_center.sport_membership_payments SET status='cancelled',updated_at=now() WHERE id=51 AND membership_id=80 AND status='confirmed'")).rowCount===1,'DUPLICATE_CANCEL');
  // DEV and PROD catalog 15 Dec: the confirmed membership bridge fires on
  // UPDATE OF updated_at (and payment columns), NOT period_start/period_end.
  // A period-only edit must not reset settled canonical payment 731.
  // Keep the legacy NULL payment_date, actual booking date, and every
  // financial field unchanged. Audit the correction separately.
  check((await client.query("UPDATE sport_center.sport_membership_payments SET period_start='2026-10-09',period_end='2026-11-09' WHERE id=75 AND membership_id=80 AND status='confirmed' AND period_start='2026-11-10' AND period_end='2026-12-10' AND payment_date IS NULL")).rowCount===1,'OCTOBER_REMAP');
  check((await client.query("UPDATE sport_center.sport_bookings SET status='cancelled',updated_at=now() WHERE id=791 AND membership_id=80 AND membership_payment_id=51 AND status='confirmed'")).rowCount===1,'BOOKING_CANCEL');
  check((await client.query("UPDATE sport_center.sport_bookings SET notes=COALESCE(notes,'') || ' | Koreksi periode #75: 2026-10-09 s/d 2026-11-09',updated_at=now() WHERE id=1347 AND membership_id=80 AND membership_payment_id=75 AND status='confirmed' AND booking_date='2026-10-05'")).rowCount===1,'BOOKING_REMAP');
  // No master-member update: #138 is the latest paid period and remains active.
  const after=(await client.query("SELECT * FROM sport_center.sport_membership_payments WHERE membership_id=80 ORDER BY id")).rows;
  const bookingsAfter=(await client.query("SELECT * FROM sport_center.sport_bookings WHERE membership_id=80 ORDER BY membership_payment_id")).rows;
  const paymentsAfter=(await client.query("SELECT * FROM sport_center.sport_payments WHERE source_membership_payment_id IN (36,46,51,75,138) ORDER BY source_membership_payment_id")).rows;
  const memberAfter=(await client.query("SELECT * FROM sport_center.sport_memberships WHERE id=80")).rows[0];
  const omit=(x,keys)=>Object.fromEntries(Object.entries(x).filter(([k])=>!keys.includes(k)));
  check(after.length===5&&exactly(after.slice(0,2),history.slice(0,2))&&after[2].status==='cancelled'&&after[3].period_start==='2026-10-09'&&after[3].period_end==='2026-11-09'&&exactly(omit(after[2],['status','updated_at']),omit(history[2],['status','updated_at']))&&exactly(omit(after[3],['period_start','period_end']),omit(history[3],['period_start','period_end']))&&exactly(after[4],history[4]),'HISTORY_READBACK');
  check(bookingsAfter.length===5&&exactly(bookingsAfter.slice(0,2),bookings.slice(0,2))&&bookingsAfter[2].status==='cancelled'&&bookingsAfter[3].booking_date==='2026-10-05'&&exactly(omit(bookingsAfter[2],['status','updated_at']),omit(bookings[2],['status','updated_at']))&&exactly(omit(bookingsAfter[3],['notes','updated_at']),omit(bookings[3],['notes','updated_at']))&&exactly(bookingsAfter[4],bookings[4]),'BOOKING_READBACK');
  check(exactly(paymentsAfter,payments)&&exactly(memberAfter,member),'ENTITLEMENT_READBACK');
  await client.query('COMMIT');
  return {sportReversalId:a,publicReversalId:b,ownerManualBookingRequired:true,bookingPaymentId:null,canonicalVoidPending:true,currentMembershipPreserved:true};
 }catch(e){await client.query('ROLLBACK');throw e}
}
