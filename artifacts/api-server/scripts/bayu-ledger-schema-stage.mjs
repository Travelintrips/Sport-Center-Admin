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
 check(['bayu_schema_ci','bayu_schema_mirror_ci'].includes(identity.rows[0]?.db)&&identity.rows[0]?.marker===true,'DATABASE_ONLY');
 await client.query('BEGIN');
 try{
  await client.query("SET LOCAL lock_timeout='4s'");
  await client.query("SELECT pg_advisory_xact_lock(hashtext('bayu-80-schema-stage-qa'))");
  const s=(await client.query("SELECT * FROM sport_center.accounting_journals WHERE id=1128 FOR UPDATE")).rows[0];
  const entries=(await client.query("SELECT * FROM public.accounting_entries WHERE id IN (33443,33462) ORDER BY id FOR UPDATE")).rows;
  check(s?.status==='posted'&&s.company_id===1&&s.payment_id===540&&s.booking_id===791&&!s.is_reversal&&Number(s.debit_amount)===300000&&Number(s.credit_revenue_amount)===270270.27&&Number(s.credit_ppn_amount)===29729.73,'SC_SOURCE');
  const count=(await client.query("SELECT (SELECT count(*) FROM sport_center.accounting_journals WHERE reversal_of_id=1128)::int sc,(SELECT count(*) FROM public.accounting_entries WHERE source='historical_duplicate_reversal' AND source_id=33462 AND company_id=$1)::int pub",[s.company_id])).rows[0];
  check(count.sc===0&&count.pub===0,'REPLAY');
  check(entries.length===2&&entries.every((e,i)=>e.id===[33443,33462][i]&&e.source_id===[530,540][i]&&e.status==='posted'&&e.journal_id===8194&&e.company_id===s.company_id&&!e.is_voided&&!e.is_reversed&&Number(e.total_debit)===300000&&Number(e.total_credit)===300000),'PUBLIC_SOURCE');
  const originalSc=(await client.query("SELECT * FROM sport_center.accounting_journal_lines WHERE journal_id=1128 ORDER BY id FOR UPDATE")).rows;
  const originalPublic=(await client.query("SELECT * FROM public.accounting_entry_lines WHERE entry_id=33462 ORDER BY id FOR UPDATE")).rows;
  const valid=(await client.query("SELECT * FROM public.accounting_entry_lines WHERE entry_id=33443 ORDER BY id FOR UPDATE")).rows;
  check(exactly(scLines(originalSc),scExpected)&&exactly(pubLines(originalPublic),publicExpected)&&exactly(pubLines(valid),publicExpected),'SOURCE_LINES');

  // The historical reporting projection can use a different account from
  // the current public entry (e.g. a later COA reclassification). A balanced
  // public offset alone is insufficient. Preserve both historic mirrors,
  // and refuse before the first write if an ordinary offset would not net
  // the duplicate mirror to zero. Any companion correction needs an
  // independently approved accounting path; never rewrite source rows.
  const refs=entries.map(e=>e.entry_number);
  check(refs.every(r=>typeof r==='string'&&r.length>0)&&refs[0]!==refs[1],'PUBLIC_SOURCE_REFERENCE');
  const readFleetOriginal=async(lock=false)=>(await client.query(
    "SELECT id,account_id,debit,credit,source_type,source_id,source_ref,period,ledger_date::text AS ledger_date,is_voided FROM public.fleet_ledger_entries WHERE company_id=$1 AND source_ref=ANY($2::text[]) ORDER BY id"+(lock?" FOR UPDATE":""),[s.company_id,refs])).rows;
  const originalFleet=await readFleetOriginal(true);
  const exactHistoricalMirror=(entry,expected)=>{
   const mirror=originalFleet.filter(r=>r.source_ref===entry.entry_number);
   return mirror.length===3&&mirror.every(r=>r.source_type==='sport_center_payment'&&Number(r.source_id)===entry.source_id&&r.period==='2026-09'&&r.ledger_date==='2026-09-08'&&r.is_voided===false)&&exactly(pubLines(mirror),expected);
  };
  check(originalFleet.length===6&&exactHistoricalMirror(entries[0],publicExpected)&&exactHistoricalMirror(entries[1],publicExpected),'FLEET_HISTORICAL_ACCOUNT_MAPPING_REVIEW_REQUIRED');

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

  const accountPayments=(await client.query("SELECT * FROM public.accounting_payments WHERE id IN (11619,11628) ORDER BY id FOR UPDATE")).rows;
  const mirrorPayments=(await client.query("SELECT * FROM public.sport_payments WHERE source_payment_id IN (530,540,731,926) ORDER BY source_payment_id FOR UPDATE")).rows;
  const mirrorBookings=(await client.query("SELECT * FROM public.sport_bookings WHERE sc_booking_id IN (758,791,1347,1890) ORDER BY sc_booking_id FOR UPDATE")).rows;
  const scTax=(await client.query("SELECT * FROM sport_center.tax_transactions WHERE (reference_type='sport_center_payment' AND reference_id IN (530,540)) OR reversal_of_id=5421 ORDER BY id FOR UPDATE")).rows;
  const pubTax=(await client.query("SELECT * FROM public.gl_tax_lines WHERE accounting_entry_id IN (33443,33462) ORDER BY id FOR UPDATE")).rows;
  check(accountPayments.length===2&&accountPayments.every((p,i)=>p.id===[11619,11628][i]&&p.company_id===1&&p.status==='posted'&&p.journal_id===8194&&p.entry_id===[33443,33462][i]&&p.void_entry_id===null&&p.source_type==='sport_center'&&p.source_doc_id===[202035,205515][i]&&Number(p.amount)===300000),'ACCOUNTING_PAYMENT_SOURCE');
  check(mirrorPayments.length===4&&mirrorPayments.every((p,i)=>Number(p.source_payment_id)===[530,540,731,926][i]&&p.company_id===1&&p.status==='paid'&&p.posting_status==='posted'&&Number(p.amount)===300000)&&mirrorPayments[1].id===205515&&mirrorPayments[1].accounting_payment_id===11628&&Number(mirrorPayments[1].entry_id)===33462&&mirrorPayments[1].booking_id===15161&&mirrorPayments[1].settlement_status==='unsettled'&&mirrorPayments[1].mdr_posting_status==='unposted','PUBLIC_MIRROR_SOURCE');
  check(mirrorBookings.length===4&&mirrorBookings.every((b,i)=>b.id===[15078,15161,16216,16304][i]&&b.status==='confirmed'&&b.payment_status==='paid'&&Number(b.total_amount)===300000),'PUBLIC_BOOKING_SOURCE');
  check(scTax.length===2&&scTax.every((t,i)=>t.id===[5392,5421][i]&&t.reference_id===[530,540][i]&&t.reference_type==='sport_center_payment'&&t.status==='posted'&&t.transaction_type==='original'&&t.reversal_of_id===null&&t.transaction_date==='2026-09-08'&&t.tax_code==='PPN_OUT_11'&&Number(t.tax_rate)===11&&Number(t.dpp)===270270&&Number(t.tax_amount)===29730&&Number(t.dpp_nilai_lain)===247747.5&&Number(t.grand_total)===300000),'SC_TAX_SOURCE');
  check(pubTax.length===2&&pubTax.every((t,i)=>t.id===[3972,3982][i]&&t.company_id===1&&t.accounting_entry_id===[33443,33462][i]&&t.tax_type==='PPN_OUT'&&t.direction==='out'&&t.period==='2026-09'&&t.entity_type==='sport_center_payment'&&t.entity_id===String([530,540][i])&&Number(t.rate)===11&&Number(t.base_amount)===270270&&Number(t.tax_amount)===29730&&t.is_reported===false&&t.reported_at===null),'PUBLIC_TAX_SOURCE');

  // Synthetic same-period scenario: both original and offset belong to the
  // original tax month. Real posting date and tax treatment are NOT authorized.
  // The existing accounting period guards remain active.
  const day='2026-09-08';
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
   (entry_number,journal_id,date,ref,description,status,entry_status,source,source_id,total_debit,total_credit,company_id,created_by_id,correlation_id,previous_entry_id)
   VALUES($1,8194,$2::date,$1,'QA duplicate correction','draft','DRAFT','historical_duplicate_reversal',33462,300000,300000,$3,'qa-only',$1,33462)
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
  // Append-only historical reversal pattern: keep original entry posted
  // and attach the compensating entry. Do not void the shared journal.
  check((await client.query("UPDATE public.accounting_entries SET is_reversed=true,void_entry_id=$1,void_reason='QA duplicate reversal',voided_by='qa-only',voided_at=now() WHERE id=33462 AND status='posted' AND NOT is_reversed AND void_entry_id IS NULL",[b])).rowCount===1,'PUBLIC_REVERSAL_LINK');
  check((await client.query("UPDATE public.accounting_payments SET status='voided',void_entry_id=$1,void_reason='QA duplicate reversal',voided_at=now(),updated_at=now() WHERE id=11628 AND entry_id=33462 AND status='posted' AND void_entry_id IS NULL",[b])).rowCount===1,'ACCOUNTING_PAYMENT_VOID');
  // Tax reporting has its own independently rounded original projection.
  // The existing SC summary excludes reversed original transactions; the
  // period report sums the original and the equal negative reversal.
  const scTaxReverse=(await client.query(`INSERT INTO sport_center.tax_transactions
    (reference_type,reference_id,reference_number,tax_code,tax_rate,dpp,tax_amount,transaction_date,status,transaction_type,reversal_of_id,dpp_nilai_lain,grand_total)
    SELECT reference_type,reference_id,reference_number,tax_code,tax_rate,-dpp,-tax_amount,transaction_date,'reversed','reversal',id,-dpp_nilai_lain,-grand_total
    FROM sport_center.tax_transactions WHERE id=5421 RETURNING id`)).rows[0].id;
  check((await client.query("UPDATE sport_center.tax_transactions SET status='reversed' WHERE id=5421 AND status='posted'")).rowCount===1,'SC_TAX_VOID');
  const publicTaxReverse=(await client.query(`INSERT INTO public.gl_tax_lines
    (company_id,accounting_entry_id,tax_type,rate,base_amount,tax_amount,direction,period,entity_type,entity_id,is_reported)
    SELECT company_id,$1,tax_type,rate,-base_amount,-tax_amount,direction,period,'historical_duplicate_reversal',id::text,false
    FROM public.gl_tax_lines WHERE id=3982 RETURNING id`,[b])).rows[0].id;
  check((await client.query("UPDATE sport_center.sport_payments SET status='rejected' WHERE id=540 AND source_membership_payment_id=51 AND status='confirmed' AND settlement_status='unsettled'")).rowCount===1,'CANONICAL_VOID');
  check((await client.query("UPDATE public.sport_payments SET status='reversed',posting_status='reversed',updated_at=now() WHERE id=205515 AND source_payment_id=540 AND accounting_payment_id=11628 AND entry_id=33462 AND status='paid' AND posting_status='posted'")).rowCount===1,'MIRROR_VOID');
  // The live sync trigger may legitimately queue an accounting review.
  // A row-count alone does not prove finality. Abort the entire financial
  // transaction if the review is required; never reset the marker here.
  const mirrorState=(await client.query("SELECT status,posting_status,posting_error FROM public.sport_payments WHERE id=205515")).rows[0];
  check(mirrorState?.posting_status!=='manual_review','MIRROR_REVIEW_REQUIRED');
  check(mirrorState?.status==='reversed'&&mirrorState?.posting_status==='reversed'&&mirrorState?.posting_error==null,'MIRROR_POST_STATE');
  check((await client.query("UPDATE public.sport_bookings SET status='cancelled',payment_status='cancelled',updated_at=now() WHERE id=15161 AND sc_booking_id=791 AND payment_status='paid'")).rowCount===1,'MIRROR_BOOKING_VOID');
  // The fixture models the desired membership transition without changing
  // cash or creating a new payment. Live runtime trigger behavior and
  // reporting semantics still require independent validation.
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
  check(paymentsAfter.length===payments.length&&paymentsAfter.every((p,i)=>p.id===540?p.status==='rejected'&&exactly(omit(p,['status']),omit(payments[i],['status'])):exactly(p,payments[i]))&&exactly(memberAfter,member),'ENTITLEMENT_READBACK');
  const apAfter=(await client.query("SELECT * FROM public.accounting_payments WHERE id IN (11619,11628) ORDER BY id")).rows;
  const mpAfter=(await client.query("SELECT * FROM public.sport_payments WHERE source_payment_id IN (530,540,731,926) ORDER BY source_payment_id")).rows;
  const mbAfter=(await client.query("SELECT * FROM public.sport_bookings WHERE sc_booking_id IN (758,791,1347,1890) ORDER BY sc_booking_id")).rows;
  const entryAfter=(await client.query("SELECT * FROM public.accounting_entries WHERE id IN (33443,33462) ORDER BY id")).rows;
  check(exactly(apAfter[0],accountPayments[0])&&apAfter[1].status==='voided'&&apAfter[1].void_entry_id===b&&exactly(omit(apAfter[1],['status','void_entry_id','void_reason','voided_at','updated_at']),omit(accountPayments[1],['status','void_entry_id','void_reason','voided_at','updated_at'])),'ACCOUNTING_VOID_READBACK');
  check(mpAfter.length===4&&mpAfter.every((p,i)=>p.id===205515?p.status==='reversed'&&p.posting_status==='reversed'&&exactly(omit(p,['status','posting_status','updated_at']),omit(mirrorPayments[i],['status','posting_status','updated_at'])):exactly(p,mirrorPayments[i])),'PUBLIC_MIRROR_READBACK');
  check(mbAfter.length===4&&mbAfter.every((p,i)=>p.id===15161?p.status==='cancelled'&&p.payment_status==='cancelled'&&exactly(omit(p,['status','payment_status','updated_at']),omit(mirrorBookings[i],['status','payment_status','updated_at'])):exactly(p,mirrorBookings[i])),'PUBLIC_BOOKING_READBACK');
  check(exactly(entryAfter[0],entries[0])&&entryAfter[1].status==='posted'&&entryAfter[1].is_reversed&&entryAfter[1].void_entry_id===b&&exactly(omit(entryAfter[1],['is_reversed','void_entry_id','void_reason','voided_by','voided_at']),omit(entries[1],['is_reversed','void_entry_id','void_reason','voided_by','voided_at'])),'ORIGINAL_ENTRY_READBACK');
  const st=(await client.query("SELECT * FROM sport_center.tax_transactions WHERE id IN (5392,5421,$1) ORDER BY id",[scTaxReverse])).rows;
  const pt=(await client.query("SELECT * FROM public.gl_tax_lines WHERE id IN(3972,3982,$1) ORDER BY id",[publicTaxReverse])).rows;
  check(st.length===3&&exactly(st[0],scTax[0])&&st[1].status==='reversed'&&exactly(omit(st[1],['status']),omit(scTax[1],['status']))&&st[2].reversal_of_id===5421&&st[2].status==='reversed'&&st[2].transaction_type==='reversal'&&st[2].reference_id===540&&st[2].transaction_date===st[1].transaction_date&&Number(st[2].tax_amount)===-29730&&Number(st[2].dpp)===-270270&&Number(st[2].dpp_nilai_lain)===-247747.5&&Number(st[2].grand_total)===-300000,'SC_TAX_READBACK');
  check(pt.length===3&&exactly(pt.slice(0,2),pubTax)&&pt[2].accounting_entry_id===b&&pt[2].period===pt[1].period&&pt[2].entity_id==='3982'&&pt[2].is_reported===false&&Number(pt[2].tax_amount)===-29730&&Number(pt[2].base_amount)===-270270,'PUBLIC_TAX_READBACK');
  // The projector is insert-only and can swallow database errors.
  // Confirm the original mirrored rows have not been reclassified/voided,
  // and the final offset still exactly compensates the duplicate by account.
  check(exactly(await readFleetOriginal(),originalFleet),'FLEET_HISTORICAL_MIRROR_MODIFIED');
  const finalProjected=(await client.query("SELECT account_id,debit,credit,is_voided,source_type,source_id,period,ledger_date::text AS ledger_date FROM public.fleet_ledger_entries WHERE company_id=$1 AND source_ref=$2",[s.company_id,ref])).rows;
  check(finalProjected.length===3&&finalProjected.every(r=>r.is_voided===false&&r.source_type==='historical_duplicate_reversal'&&Number(r.source_id)===33462&&r.period==='2026-09'&&r.ledger_date===day)&&exactly(pubLines(finalProjected),pubReverse),'FLEET_FINAL_PROJECTION_PARITY');
  await client.query('COMMIT');
  return {sportReversalId:a,publicReversalId:b,ownerManualBookingRequired:true,bookingPaymentId:null,canonicalVoidQa:true,taxReversalQa:true,scTaxReversalId:scTaxReverse,publicTaxReversalId:publicTaxReverse,currentMembershipPreserved:true};
 }catch(e){await client.query('ROLLBACK');throw e}
}
