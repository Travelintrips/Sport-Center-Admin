import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {readFileSync} from 'node:fs';
import {postBayuLedgerStageOnIsolatedPg} from './bayu-ledger-schema-stage.mjs';
import {buildBayuHistoricalFleetReversalDraft} from './bayu-fleet-reversal-draft.mjs';
import {buildBayuProjectionFinanceReviewCandidate,verifyBayuProjectionDraftReadback} from './bayu-projection-finance-review.candidate.mjs';
const uri=new URL(process.env.BAYU_SCHEMA_QA_PG_URL??'postgresql://invalid@invalid.invalid/invalid');
if(process.env.NODE_ENV!=='test'||uri.hostname!=='127.0.0.1'||uri.port!=='55487'||!['/bayu_schema_ci','/bayu_schema_mirror_ci'].includes(uri.pathname)||uri.username!=='postgres')throw Error('QA_LOCALHOST_ONLY');
const mirrorMode=uri.pathname==='/bayu_schema_mirror_ci';
const pool=new pg.Pool({connectionString:uri.toString(),max:2});
const run=async()=>{const c=await pool.connect();try{return await postBayuLedgerStageOnIsolatedPg(c)}finally{c.release()}};
const q=(s,p)=>pool.query(s,p);
const snapshot=async()=>{
 const result={};
 for(const t of ['sport_center.accounting_journals','sport_center.accounting_journal_lines','public.accounting_entries','public.accounting_entry_lines','public.fleet_ledger_entries','sport_center.sport_memberships','sport_center.sport_membership_payments','sport_center.sport_bookings','sport_center.sport_payments','sport_center.tax_transactions','public.gl_tax_lines','public.sport_bookings','public.sport_payments','public.accounting_payments']){
  result[t]=(await q(`SELECT to_jsonb(t) AS r FROM ${t} t ORDER BY to_jsonb(t)::text`)).rows;
 }
 return result;
};
const readHistoricalEvidence=async(q)=>({
   entries:(await q(`SELECT id,company_id,source_id,source::text,status::text,date::text,entry_number,is_reversed,is_voided,voided_at,void_entry_id FROM public.accounting_entries WHERE id IN(33443,33462)`)).rows,
   publicLines:(await q(`SELECT id,entry_id,company_id,account_id,debit::text,credit::text FROM public.accounting_entry_lines WHERE entry_id IN(33443,33462)`)).rows,
   fleetLines:(await q(`SELECT id,company_id,account_id,debit::text,credit::text,source_type,source_id,source_ref,ledger_date::text,period,is_voided FROM public.fleet_ledger_entries WHERE company_id=1 AND source_ref IN('QA46','QA51')`)).rows,
   existingPublicOffsets:(await q(`SELECT count(*)::int n FROM public.accounting_entries WHERE previous_entry_id IN(33443,33462) OR (source='historical_duplicate_reversal' AND source_id IN(33443,33462))`)).rows[0].n,
   existingFleetOffsets:(await q(`SELECT count(*)::int n FROM public.fleet_ledger_entries WHERE company_id=1 AND source_type='historical_duplicate_reversal' AND source_id IN(33443,33462)`)).rows[0].n,
});
test('actual-name ledger stage uses catalog guards, draft posting, projection readback and replay refusal',async()=>{
 try{
  await q(`INSERT INTO sport_center.sport_memberships(id,start_date,end_date,status) VALUES(80,'2026-12-11','2027-01-11','active'),(81,'2026-12-01','2027-01-01','active');
   INSERT INTO sport_center.sport_membership_payments(id,membership_id,period_start,period_end,amount,status,payment_date,payment_proof_url,confirmed_at,mutation_key,accounting_ref) VALUES
   (36,80,'2026-08-03','2026-09-03',300000,'confirmed',NULL,'qa-proof-36','2026-08-03T10:00:00Z','qa-36','qa-account-36'),
   (46,80,'2026-09-08','2026-10-08',300000,'confirmed',NULL,'qa-proof-46','2026-09-08T10:00:00Z','qa-46','qa-account-46'),
   (51,80,'2026-10-09','2026-11-09',300000,'confirmed',NULL,'qa-proof-46-duplicate','2026-09-09T10:00:00Z','qa-51','qa-account-51'),
   (75,80,'2026-11-10','2026-12-10',300000,'confirmed',NULL,'qa-proof-75','2026-10-05T10:00:00Z','qa-75','qa-account-75'),
   (138,80,'2026-12-11','2027-01-11',300000,'confirmed','2026-12-15','qa-proof-138','2026-12-14T23:07:28Z','qa-138','qa-account-138'),
   (900,81,'2026-12-01','2027-01-01',300000,'confirmed','2026-12-01','qa-unrelated','2026-12-01T10:00:00Z','qa-900','qa-account-900');
   INSERT INTO sport_center.sport_bookings(id,membership_id,membership_payment_id,booking_date,status,paid_at,notes)
   SELECT CASE id WHEN 36 THEN 733 WHEN 46 THEN 758 WHEN 51 THEN 791 WHEN 75 THEN 1347 WHEN 138 THEN 1890 ELSE id+1000 END,membership_id,id,CASE id WHEN 75 THEN '2026-10-05' ELSE period_start END,'confirmed',confirmed_at,'qa original' FROM sport_center.sport_membership_payments;
   INSERT INTO sport_center.sport_payments(id,booking_id,source_membership_payment_id,amount,status,settlement_status,paid_at,confirmed_at)
   SELECT CASE p.id WHEN 36 THEN 512 WHEN 46 THEN 530 WHEN 51 THEN 540 WHEN 75 THEN 731 WHEN 138 THEN 926 ELSE p.id+1000 END,b.id,p.id,p.amount,'confirmed',CASE WHEN p.id IN(51,138) THEN 'unsettled' ELSE 'settled' END,p.confirmed_at,p.confirmed_at
   FROM sport_center.sport_membership_payments p JOIN sport_center.sport_bookings b ON b.membership_payment_id=p.id;
   INSERT INTO public.accounting_journals(id,code,name,type,company_id) VALUES(8194,'QA','QA','general',1);
   INSERT INTO public.chart_of_accounts(id,code,name,type,company_id) VALUES
    (49098,'1-1020-CST','QA historical clearing','asset',1),(49109,'2-1020-CST','Tax','liability',1),(72354,'4-1017-CST','Revenue','revenue',1),(75590,'1-1024-CST','Clearing','asset',1);
   INSERT INTO public.financial_periods(company_id,month,year,is_closed,override_allowed) VALUES(1,9,2026,false,false);
   INSERT INTO sport_center.accounting_journals(id,booking_id,payment_id,company_id,order_number,journal_type,status,debit_amount,credit_revenue_amount,credit_ppn_amount,journal_date,is_reversal)
    VALUES(1128,791,540,1,'QA-MBP-51','payment','draft',300000,270270.27,29729.73,'2026-09-08',false);
   INSERT INTO sport_center.accounting_journal_lines(journal_id,line_type,account_code,account_name,amount) VALUES
    (1128,'debit','1-1024-CST','Clearing',300000),(1128,'credit','4-1017-CST','Revenue',270270.27),(1128,'credit','2-1020-CST','Tax',29729.73);
   UPDATE sport_center.accounting_journals SET status='posted' WHERE id=1128;
   INSERT INTO public.accounting_entries(id,entry_number,journal_id,date,ref,status,entry_status,source,source_id,total_debit,total_credit,company_id,created_by_id,payment_method)
    VALUES(33443,'QA46',8194,'2026-09-08','QA46','draft','DRAFT','sport_center_payment',530,300000,300000,1,'qa-only','qris'),
          (33462,'QA51',8194,'2026-09-08','QA51','draft','DRAFT','sport_center_payment',540,300000,300000,1,'qa-only','qris');
   INSERT INTO public.accounting_entry_lines(entry_id,account_id,debit,credit,company_id)
    SELECT e.id,l.a,l.d,l.c,1 FROM public.accounting_entries e CROSS JOIN(VALUES(49109,0,29730),(72354,0,270270),(75590,300000,0))l(a,d,c);
   UPDATE public.accounting_entries SET status='posted',entry_status='POSTED' WHERE id IN(33443,33462);
   INSERT INTO public.sport_bookings(id,company_id,booking_number,customer_name,facility_name,booking_date,start_time,end_time,status,payment_status,total_amount,sc_booking_id)
   VALUES(15078,1,'QA46','QA','GYM','2026-09-08','00:00','01:00','confirmed','paid',300000,758),
     (15161,1,'QA51','QA','GYM','2026-10-09','00:00','01:00','confirmed','paid',300000,791),
     (16216,1,'QA75','QA','GYM','2026-10-05','00:00','01:00','confirmed','paid',300000,1347),
     (16304,1,'QA138','QA','GYM','2026-12-11','00:00','01:00','confirmed','paid',300000,1890);
   INSERT INTO public.sport_payments(id,company_id,booking_id,payment_number,amount,method,status,posting_status,accounting_payment_id,entry_id,source_payment_id)
   VALUES(202035,1,15078,'SCPAY-SC-530',300000,'qris','paid','posted',11619,33443,530),
     (205515,1,15161,'SCPAY-SC-540',300000,'qris','paid','posted',11628,33462,540),
     (523818,1,16216,'SCPAY-SC-731',300000,'qris','paid','posted',NULL,34839,731),
     (1409295,1,16304,'SCPAY-SC-926',300000,'qris','paid','posted',NULL,35199,926);
   INSERT INTO public.accounting_payments(id,company_id,status,amount,journal_id,entry_id,source_type,source_doc_id)
   VALUES(11619,1,'posted',300000,8194,33443,'sport_center',202035),(11628,1,'posted',300000,8194,33462,'sport_center',205515);
   INSERT INTO sport_center.tax_transactions(id,reference_type,reference_id,reference_number,tax_code,tax_rate,dpp,tax_amount,transaction_date,status,transaction_type,dpp_nilai_lain,grand_total)
   VALUES(5392,'sport_center_payment',530,'QA46','PPN_OUT_11',11,270270,29730,'2026-09-08','posted','original',247747.5,300000),
     (5421,'sport_center_payment',540,'QA51','PPN_OUT_11',11,270270,29730,'2026-09-08','posted','original',247747.5,300000);
   INSERT INTO public.gl_tax_lines(id,company_id,accounting_entry_id,tax_type,rate,base_amount,tax_amount,direction,period,entity_type,entity_id,is_reported)
   VALUES(3972,1,33443,'PPN_OUT',11,270270,29730,'out','2026-09','sport_center_payment','530',false),
     (3982,1,33462,'PPN_OUT',11,270270,29730,'out','2026-09','sport_center_payment','540',false);
   SELECT setval(pg_get_serial_sequence('sport_center.tax_transactions','id'),5421);
   SELECT setval(pg_get_serial_sequence('public.gl_tax_lines','id'),3982);
   SELECT setval(pg_get_serial_sequence('sport_center.accounting_journals','id'),1128);
   SELECT setval(pg_get_serial_sequence('public.accounting_entries','id'),33462);`);
  await q(`CREATE FUNCTION sport_center.qa_detect_membership_bridge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'QA_CANONICAL_BRIDGE_WOULD_FIRE'; END $$;
   CREATE TRIGGER qa_detect_membership_bridge AFTER INSERT OR UPDATE OF amount,payment_method,payment_proof_url,status,confirmed_at,mutation_key,accounting_ref,updated_at ON sport_center.sport_membership_payments FOR EACH ROW WHEN (lower(COALESCE(new.status,''))='confirmed') EXECUTE FUNCTION sport_center.qa_detect_membership_bridge()`);
  if(mirrorMode){
   // Install the hash-matching captured function AFTER synthetic seed only
   // inside the dedicated local fixture database. No other fixture removes it.
   await q(readFileSync(new URL('./bayu-mirror-sync-captured.qa.sql',import.meta.url),'utf8'));
   const original=await snapshot();
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    await client.query("UPDATE public.sport_payments SET status='reversed',posting_status='reversed' WHERE id=205515");
    const marker=(await client.query("SELECT status,posting_status,posting_error FROM public.sport_payments WHERE id=205515")).rows[0];
    assert.equal(marker.status,'reversed');assert.equal(marker.posting_status,'manual_review');
    assert.match(marker.posting_error,/reversal\/correction workflow/);
   }finally{await client.query('ROLLBACK');client.release()}
   assert.deepEqual(await snapshot(),original);
   await assert.rejects(run(),/BAYU_SCHEMA_MIRROR_REVIEW_REQUIRED/);
   assert.deepEqual(await snapshot(),original);
   const guard=(await q("SELECT md5(pg_get_functiondef(p.oid)) hash,t.tgenabled FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgname='trg_sync_sport_payment_to_accounting' AND t.tgrelid='public.sport_payments'::regclass")).rows[0];
   assert.deepEqual(guard,{hash:'020899e0125cb64c75c82e2481894e7a',tgenabled:'O'});
   console.log('PASS_BAYU_ACTUAL_MIRROR_REVIEW_FULL_ROLLBACK');
   // Model the observed historical divergence in a disposable transaction.
   // Read the exact catalog definitions and actual fixture line IDs for the
   // candidate handoff. Parent v9 metadata is synthetic, not an approval.
   const reviewClient=await pool.connect();
   try{
    await reviewClient.query('BEGIN');
    const rq=(sql,params)=>reviewClient.query(sql,params);
    const drift=await rq(`UPDATE public.fleet_ledger_entries SET account_id=49098,account_code='1-1020-CST',account_name='QA historical clearing' WHERE company_id=1 AND source_ref IN('QA46','QA51') AND account_id=75590`);
    assert.equal(drift.rowCount,2);
    const source=await readHistoricalEvidence(rq);
    await rq('ALTER TRIGGER test_ae_lines_ledger ON public.accounting_entry_lines RENAME TO trg_sync_entry_line_to_ledger');
    const cats=(await rq(`SELECT p.proname,md5(pg_get_functiondef(p.oid)) hash,md5(pg_get_triggerdef(t.oid)) trigger_hash,t.tgenabled FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE (t.tgrelid='public.accounting_entry_lines'::regclass AND p.proname='fn_sync_entry_line_to_ledger') OR (t.tgrelid='public.sport_payments'::regclass AND p.proname='sync_sport_payment_to_accounting')`)).rows;
    assert.equal(cats.length,2);
    const projector=cats.find(c=>c.proname==='fn_sync_entry_line_to_ledger');
    const mirror=cats.find(c=>c.proname==='sync_sport_payment_to_accounting');
    const catalog={projectorHash:projector?.hash,projectorTriggerHash:projector?.trigger_hash,projectorEnabled:projector?.tgenabled,mirrorSyncHash:mirror?.hash,mirrorSyncTriggerHash:mirror?.trigger_hash,mirrorSyncEnabled:mirror?.tgenabled};
    assert.deepEqual(catalog,{projectorHash:'de12fb2b61680f63b35c96235b822d84',projectorTriggerHash:'53d44893599b0d88a8c1c02a8547f812',projectorEnabled:'O',mirrorSyncHash:'020899e0125cb64c75c82e2481894e7a',mirrorSyncTriggerHash:'bb493af8f882ecab790ef8e633cacb4f',mirrorSyncEnabled:'O'});
    const digest='a'.repeat(64);
    const baseSnapshot={caseId:'SC-BAYU-80-20261214',membershipId:80,decision:'NO_GO',readOnly:true,reviewFingerprintVersion:'v9',reviewFingerprint:digest,financeReviewHandoff:{purpose:'sc-bayu-80-historical-duplicate-finance-review-v1',status:'DRAFT_READY_FOR_FINANCE_REVIEW',snapshotVersion:'v9',snapshotDigest:digest,companyId:1,membershipId:80,duplicateMembershipPaymentId:51,duplicatePublicEntryId:33462,preservePublicEntryId:33443,originalSportCenterJournalId:1128,publicAccountingPaymentId:11628,draftPostingDate:'2026-09-08',executionAllowed:false,cashOutflowAllowed:false,novemberReceiptCreationAllowed:false}};
    const handoff=buildBayuProjectionFinanceReviewCandidate({baseSnapshot,evidence:source,projectionCatalog:catalog});
    assert.equal(handoff.status,'PROJECTION_DRAFT_READY_FOR_INDEPENDENT_REVIEW_ONLY');
    assert.match(handoff.candidateDigest,/^[a-f0-9]{64}$/);
    assert.equal(handoff.executionAllowed,false);assert.equal(handoff.ownerOtpIssuanceEnabled,false);
    const candidateAfterDrift=buildBayuProjectionFinanceReviewCandidate({baseSnapshot,evidence:{...source,existingFleetOffsets:1},projectionCatalog:catalog});
    assert.equal(candidateAfterDrift.candidateDigest,null);
    // Proof of the desired distinct draft shape, only in this disposable
    // transaction. No posting, no supported runtime projection writer, and
    // neither captured trigger nor an original source row is changed here.
    await rq('SAVEPOINT qa_distinct_draft_readback');
    try {
     const before={baseSnapshot,evidence:source,projectionCatalog:catalog};
     const ref='QA-DISTINCT-DRAFT-READBACK';
     const offset=(await rq(`INSERT INTO public.accounting_entries
       (entry_number,journal_id,date,ref,status,entry_status,source,source_id,total_debit,total_credit,company_id,created_by_id,previous_entry_id)
       VALUES($1,8194,'2026-09-08',$1,'draft','DRAFT','historical_duplicate_reversal',33462,300000,300000,1,'qa-only',33462) RETURNING id`,[ref])).rows[0].id;
     await rq(`INSERT INTO public.accounting_entry_lines(entry_id,account_id,debit,credit,company_id)
       SELECT $1,account_id,credit,debit,company_id FROM public.accounting_entry_lines WHERE entry_id=33462`,[offset]);
     const readback=async()=>{
      const readCatalog=(await rq(`SELECT p.proname,md5(pg_get_functiondef(p.oid)) hash,md5(pg_get_triggerdef(t.oid)) trigger_hash,t.tgenabled FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE (t.tgrelid='public.accounting_entry_lines'::regclass AND p.proname='fn_sync_entry_line_to_ledger') OR (t.tgrelid='public.sport_payments'::regclass AND p.proname='sync_sport_payment_to_accounting')`)).rows;
      assert.equal(readCatalog.length,2);
      const p=readCatalog.find(x=>x.proname==='fn_sync_entry_line_to_ledger'),m=readCatalog.find(x=>x.proname==='sync_sport_payment_to_accounting');
      return verifyBayuProjectionDraftReadback({before,afterEvidence:await readHistoricalEvidence(rq),afterCatalog:{projectorHash:p?.hash,projectorTriggerHash:p?.trigger_hash,projectorEnabled:p?.tgenabled,mirrorSyncHash:m?.hash,mirrorSyncTriggerHash:m?.trigger_hash,mirrorSyncEnabled:m?.tgenabled},
       offsetHeader:(await rq(`SELECT id,entry_number,company_id,journal_id,source::text,source_id,previous_entry_id,date::text,status::text,entry_status,is_reversed,is_voided,voided_at,void_entry_id,total_debit::text,total_credit::text FROM public.accounting_entries WHERE id=$1`,[offset])).rows[0],
       publicOffsetLines:(await rq(`SELECT id,entry_id,company_id,account_id,debit::text,credit::text FROM public.accounting_entry_lines WHERE entry_id=$1`,[offset])).rows,
       fleetOffsetLines:(await rq(`SELECT id,company_id,account_id,debit::text,credit::text,source_type,source_id,source_ref,ledger_date::text,period,is_voided FROM public.fleet_ledger_entries WHERE company_id=1 AND source_ref=$1`,[ref])).rows});
     };
     assert.equal((await readback()).status,'FLEET_DRAFT_READBACK_MISMATCH');
     // Simulate the required output of a future authoritative projection
     // lifecycle by reshaping just the freshly generated, uncommitted draft
     // clearing row. This is a fixture stimulus, NOT deployment SQL or an
     // approved correction path; old posted rows are never edited here.
     const draftRow=(await rq(`SELECT id FROM public.fleet_ledger_entries WHERE company_id=1 AND source_type='historical_duplicate_reversal' AND source_id=33462 AND source_ref=$1 AND account_id=75590 AND debit=0 AND credit=300000 AND NOT is_voided`,[ref])).rows;
     assert.equal(draftRow.length,1);
     const simulated=await rq(`UPDATE public.fleet_ledger_entries f SET account_id=a.id,account_code=a.code,account_name=a.name,account_type=a.type::text FROM public.chart_of_accounts a WHERE f.id=$1 AND f.source_ref=$2 AND f.company_id=1 AND a.id=49098 AND a.company_id=1`,[draftRow[0].id,ref]);
     assert.equal(simulated.rowCount,1);
     const checked=await readback();
     assert.equal(checked.status,'DISTINCT_DRAFT_READBACK_MATCHED_REVIEW_ONLY');
     assert.equal(checked.candidateDigest,handoff.candidateDigest);
     assert.equal(checked.originalEvidenceUnchanged,true);assert.equal(checked.postingAuthorized,false);
     const observer=(await q(`SELECT (SELECT count(*) FROM public.accounting_entries WHERE entry_number=$1)::int AS public_count,(SELECT count(*) FROM public.fleet_ledger_entries WHERE source_ref=$1)::int AS fleet_count`,[ref])).rows[0];
     assert.deepEqual(observer,{public_count:0,fleet_count:0});
     const publicNet=(await rq(`SELECT l.account_id,sum(l.debit-l.credit)::text AS net FROM public.accounting_entry_lines l JOIN public.accounting_entries e ON e.id=l.entry_id WHERE e.company_id=1 AND e.entry_number=ANY($1::text[]) GROUP BY l.account_id HAVING sum(l.debit-l.credit)<>0`,[['QA46','QA51',ref]])).rows;
     const fleetNet=(await rq(`SELECT account_id,sum(debit-credit)::text AS net FROM public.fleet_ledger_entries WHERE company_id=1 AND source_ref=ANY($1::text[]) AND NOT is_voided GROUP BY account_id HAVING sum(debit-credit)<>0`,[['QA46','QA51',ref]])).rows;
     const vector=rows=>Object.fromEntries(rows.map(r=>[String(r.account_id),Number(r.net)]));
     assert.deepEqual(vector(publicNet),{'75590':300000,'49109':-29730,'72354':-270270});
     assert.deepEqual(vector(fleetNet),{'49098':300000,'49109':-29730,'72354':-270270});
     // Inject uncertainty after the matching readback: same verifier refuses
     // a wrong new row. Nothing is posted, and the savepoint restores both.
     await rq(`UPDATE public.fleet_ledger_entries SET is_voided=true WHERE id=$1 AND source_ref=$2`,[draftRow[0].id,ref]);
     assert.equal((await readback()).status,'FLEET_DRAFT_READBACK_MISMATCH');
    } finally {await rq('ROLLBACK TO SAVEPOINT qa_distinct_draft_readback');}
    assert.deepEqual(await readHistoricalEvidence(rq),source);
    console.log('PASS_BAYU_DISTINCT_DRAFT_EXACT_READBACK_AND_ATOMIC_ROLLBACK_QA_ONLY');
    // The current production/DEV review roles are NOT changed. Demonstrate
    // the additional candidate read surface only in this disposable DB.
    // A witness ledger row outside the case must be invisible to the role.
    await rq(`INSERT INTO public.fleet_ledger_entries(company_id,ledger_date,period,source_type,source_id,source_ref,account_id,account_code,account_name,account_type,debit,credit,description,created_by)
      SELECT company_id,ledger_date,period,source_type,999999,'QA-UNRELATED',account_id,account_code,account_name,account_type,debit,credit,'QA unrelated witness',created_by FROM public.fleet_ledger_entries WHERE source_ref='QA46' LIMIT 1`);
    // Another company may reuse a reference: never reveal it.
    await rq(`INSERT INTO public.fleet_ledger_entries(company_id,ledger_date,period,source_type,source_id,source_ref,account_id,account_code,account_name,account_type,debit,credit,description,created_by)
      SELECT 2,ledger_date,period,source_type,source_id,source_ref,account_id,account_code,account_name,account_type,debit,credit,'QA cross-company witness',created_by FROM public.fleet_ledger_entries WHERE company_id=1 AND source_ref='QA46' LIMIT 1`);
    // Recreate the actual disabled DEV role and original policy/column shape
    // only inside this disposable database; apply the exact candidate SQL.
    await rq(`CREATE ROLE sc_bayu_case_review_dev NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB CONNECTION LIMIT 0; GRANT USAGE ON SCHEMA public TO sc_bayu_case_review_dev;
      ALTER TABLE public.accounting_entries ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.accounting_entry_lines ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.fleet_ledger_entries ENABLE ROW LEVEL SECURITY;
      CREATE POLICY bayu_case_source_read_dev ON public.accounting_entries FOR SELECT TO sc_bayu_case_review_dev USING (id IN(33443,33462) OR previous_entry_id IN(33443,33462) OR (source::text='historical_duplicate_reversal' AND source_id IN(33443,33462)));
      CREATE POLICY bayu_case_source_limit_dev ON public.accounting_entries AS RESTRICTIVE FOR SELECT TO sc_bayu_case_review_dev USING (id IN(33443,33462) OR previous_entry_id IN(33443,33462) OR (source::text='historical_duplicate_reversal' AND source_id IN(33443,33462)));
      CREATE POLICY bayu_case_source_read_dev ON public.accounting_entry_lines FOR SELECT TO sc_bayu_case_review_dev USING (entry_id IN(33443,33462));
      CREATE POLICY bayu_case_source_limit_dev ON public.accounting_entry_lines AS RESTRICTIVE FOR SELECT TO sc_bayu_case_review_dev USING (entry_id IN(33443,33462));
      GRANT SELECT(id,company_id,source_id,source,status,date,is_reversed,is_voided,voided_at,previous_entry_id) ON public.accounting_entries TO sc_bayu_case_review_dev;
      GRANT SELECT(id,entry_id,account_id,debit,credit) ON public.accounting_entry_lines TO sc_bayu_case_review_dev;
      SAVEPOINT no_fleet_scope; SET LOCAL ROLE sc_bayu_case_review_dev`);
    await assert.rejects(rq('SELECT id FROM public.fleet_ledger_entries LIMIT 1'),/permission denied/);
    await rq('ROLLBACK TO SAVEPOINT no_fleet_scope');
    const scopeSql=readFileSync(new URL('./bayu-projection-read-scope.dev.candidate.sql',import.meta.url),'utf8');
    await rq('SAVEPOINT not_dev');
    await assert.rejects(rq(scopeSql),/BAYU_DEV_SANDBOX_ONLY/);
    await rq('ROLLBACK TO SAVEPOINT not_dev');
    // Marker only, no real merchant rows or credentials.
    await rq('CREATE TABLE sport_center.qris_email_transactions_dev(id integer)');
    await rq(scopeSql);
    await rq('SAVEPOINT duplicate_policy');
    await assert.rejects(rq(scopeSql),/BAYU_PROJECTION_SCOPE_ALREADY_EXISTS/);
    await rq('ROLLBACK TO SAVEPOINT duplicate_policy');
    await rq('SET LOCAL ROLE sc_bayu_case_review_dev');
    const restricted=await readHistoricalEvidence(rq);
    const scopedHandoff=buildBayuProjectionFinanceReviewCandidate({baseSnapshot,evidence:restricted,projectionCatalog:catalog});
    assert.equal(scopedHandoff.candidateDigest,handoff.candidateDigest);
    const scope=(await rq(`SELECT count(id)::int n,has_table_privilege('public.fleet_ledger_entries','INSERT') AS can_insert,has_table_privilege('public.fleet_ledger_entries','UPDATE') AS can_update,has_table_privilege('public.fleet_ledger_entries','DELETE') AS can_delete FROM public.fleet_ledger_entries`)).rows[0];
    assert.deepEqual(scope,{n:6,can_insert:false,can_update:false,can_delete:false});
    await rq('SAVEPOINT private_column');
    await assert.rejects(rq('SELECT description FROM public.fleet_ledger_entries LIMIT 1'),/permission denied/);
    await rq('ROLLBACK TO SAVEPOINT private_column');
    await rq('RESET ROLE');
    // Verify that scope detects case-linked offset evidence, rather than
    // hiding it to produce a false zero-replay count.
    await rq(`INSERT INTO public.fleet_ledger_entries(company_id,ledger_date,period,source_type,source_id,source_ref,account_id,account_code,account_name,account_type,debit,credit,description,created_by)
      SELECT company_id,ledger_date,period,'historical_duplicate_reversal',33462,'QA-LINKED-OFFSET',account_id,account_code,account_name,account_type,debit,credit,'QA offset witness',created_by FROM public.fleet_ledger_entries WHERE company_id=1 AND source_ref='QA51' LIMIT 1`);
    await rq('SET LOCAL ROLE sc_bayu_case_review_dev');
    const replayEvidence=await readHistoricalEvidence(rq);
    assert.equal(replayEvidence.existingFleetOffsets,1);
    assert.equal(buildBayuProjectionFinanceReviewCandidate({baseSnapshot,evidence:replayEvidence,projectionCatalog:catalog}).candidateDigest,null);
    await rq('RESET ROLE');
    console.log('PASS_BAYU_CANDIDATE_SCOPED_READ_WITHOUT_WRITE_OR_FALLBACK');
    console.log('PASS_BAYU_EXACT_DEV_SCOPE_DDL_AND_CROSS_COMPANY_REFUSAL_ROLLBACK');
   }finally{await reviewClient.query('ROLLBACK');reviewClient.release()}
   assert.deepEqual(await snapshot(),original);
   console.log('PASS_BAYU_PROJECTION_FINANCE_REVIEW_CANDIDATE_REALPG_ROLLBACK');
   return;
  }
  const initial=await snapshot();
  // Model the observed legacy account mapping ONLY in this disposable fixture.
  // The live fleet rows must not be edited; this is pre-existing source evidence.
  const shifted=await q("UPDATE public.fleet_ledger_entries SET account_id=49098,account_code='1-1020-CST',account_name='QA historical clearing' WHERE company_id=1 AND source_ref IN('QA46','QA51') AND account_id=75590");
  assert.equal(shifted.rowCount,2);
  const mismapped=await snapshot();
  await assert.rejects(run(),/BAYU_SCHEMA_FLEET_HISTORICAL_ACCOUNT_MAPPING_REVIEW_REQUIRED/);
  assert.deepEqual(await snapshot(),mismapped);
  // The plan derives both independent offsets from exact historical rows.
  // It is deliberately non-executable; no projector mechanism is installed.
  const evidence=await readHistoricalEvidence(q);
  const plan=buildBayuHistoricalFleetReversalDraft(evidence);
  assert.equal(plan.status,'DISTINCT_HISTORICAL_PROJECTION_DRAFT_FINANCE_REVIEW_REQUIRED');
  assert.equal(plan.readOnly,true);assert.equal(plan.executable,false);assert.equal(plan.postingDateApprovedForExecution,false);
  const lines=rows=>rows.map(({accountId,debit,credit})=>[accountId,debit,credit]);
  assert.deepEqual(lines(plan.draft.publicLines),[[49109,'29730.00','0.00'],[72354,'270270.00','0.00'],[75590,'0.00','300000.00']]);
  assert.deepEqual(lines(plan.draft.historicalFleetLines),[[49098,'0.00','300000.00'],[49109,'29730.00','0.00'],[72354,'270270.00','0.00']]);
  for(const mutate of [
   e=>e.fleetLines.pop(),e=>e.fleetLines[0].is_voided=true,e=>e.fleetLines[0].company_id=2,
   e=>e.fleetLines[0].period='2026-10',e=>e.fleetLines[0].debit='9.01',e=>e.fleetLines[0].source_id=999,
   e=>e.entries[0].is_reversed=true,e=>e.publicLines[0].account_id=999,e=>e.existingFleetOffsets=1,
   e=>e.fleetLines[0].id=e.fleetLines[1].id,e=>e.existingPublicOffsets=1,
  ]){const bad=structuredClone(evidence);mutate(bad);const rejected=buildBayuHistoricalFleetReversalDraft(bad);assert.equal(rejected.draft,null);assert.equal(rejected.executable,false)}
  assert.deepEqual(await snapshot(),mismapped);
  console.log('PASS_BAYU_HISTORICAL_FLEET_REVERSAL_DRAFT_AND_REFUSALS');
  // Counterexample, using the existing projector in a rolled-back disposable
  // transaction. An ordinary public companion would flow to BOTH ledgers;
  // do not post it as a correction for a projection-only account difference.
  const projectionClient=await pool.connect();
  try{
   await projectionClient.query('BEGIN');
   const pq=(sql,params)=>projectionClient.query(sql,params);
   const publicNet=async(refs)=>(await pq(`SELECT a.account_id,SUM(a.debit-a.credit)::text net
     FROM public.accounting_entry_lines a JOIN public.accounting_entries e ON e.id=a.entry_id
     WHERE e.company_id=1 AND e.entry_number=ANY($1::text[]) GROUP BY a.account_id`,[refs])).rows;
   const fleetNet=async(refs)=>(await pq(`SELECT account_id,SUM(debit-credit)::text net
     FROM public.fleet_ledger_entries WHERE company_id=1 AND NOT is_voided
     AND source_ref=ANY($1::text[]) GROUP BY account_id`,[refs])).rows;
   const vector=rows=>Object.fromEntries(rows.filter(r=>Number(r.net)!==0).map(r=>[String(r.account_id),Number(r.net)]));
   const validPublic=vector(await publicNet(['QA46']));
   const validFleet=vector(await fleetNet(['QA46']));
   assert.deepEqual(validPublic,{'49109':-29730,'72354':-270270,'75590':300000});
   assert.deepEqual(validFleet,{'49098':300000,'49109':-29730,'72354':-270270});
   const qaDraft=async(ref,source,sourceId)=>(await pq(`INSERT INTO public.accounting_entries
    (entry_number,journal_id,date,ref,status,entry_status,source,source_id,total_debit,total_credit,company_id,created_by_id)
    VALUES($1,8194,'2026-09-08',$1,'draft','DRAFT',$2::accounting_entry_source,$3,300000,300000,1,'qa-only') RETURNING id`,[ref,source,sourceId])).rows[0].id;
   const offsetRef='QA-DRIFT-OFFSET';
   const offset=await qaDraft(offsetRef,'historical_duplicate_reversal',33462);
   await pq(`INSERT INTO public.accounting_entry_lines(entry_id,account_id,debit,credit,company_id)
      SELECT $1,account_id,credit,debit,company_id FROM public.accounting_entry_lines WHERE entry_id=33462`,[offset]);
   const withOffset=['QA46','QA51',offsetRef];
   assert.deepEqual(vector(await publicNet(withOffset)),validPublic);
   assert.deepEqual(vector(await fleetNet(withOffset)),{'49098':600000,'49109':-29730,'72354':-270270,'75590':-300000});
   // No approved posting is being modelled: both new headers remain DRAFT.
   // The actual insert-only projector already mirrors their lines.
   const companionRef='QA-DRIFT-COMPANION';
   const companion=await qaDraft(companionRef,'manual',null);
   await pq(`INSERT INTO public.accounting_entry_lines(entry_id,account_id,debit,credit,company_id)
      VALUES($1,75590,300000,0,1),($1,49098,0,300000,1)`,[companion]);
   const withCompanion=[...withOffset,companionRef];
   assert.deepEqual(vector(await fleetNet(withCompanion)),validFleet);
   assert.deepEqual(vector(await publicNet(withCompanion)),{'49098':-300000,'49109':-29730,'72354':-270270,'75590':600000});
   assert.notDeepEqual(vector(await publicNet(withCompanion)),validPublic);
   const drafted=(await pq(`SELECT status::text,entry_status FROM public.accounting_entries WHERE id=ANY($1::int[]) ORDER BY id`,[[offset,companion]])).rows;
   assert.deepEqual(drafted,[{status:'draft',entry_status:'DRAFT'},{status:'draft',entry_status:'DRAFT'}]);
   // Public and fleet must each retain their own valid historical vector.
   // This test does not grant a projection-specific accounting write path.
  }finally{await projectionClient.query('ROLLBACK');projectionClient.release()}
  assert.deepEqual(await snapshot(),mismapped);
  console.log('PASS_BAYU_ORDINARY_COMPANION_DUAL_LEDGER_COUNTEREXAMPLE_ROLLBACK');
  const restored=await q("UPDATE public.fleet_ledger_entries SET account_id=75590,account_code='1-1024-CST',account_name='Clearing' WHERE company_id=1 AND source_ref IN('QA46','QA51') AND account_id=49098");
  assert.equal(restored.rowCount,2);
  assert.deepEqual(await snapshot(),initial);
  console.log('PASS_BAYU_FLEET_HISTORICAL_MAPPING_DRIFT_REFUSED_BEFORE_WRITE');

  await assert.rejects(q("UPDATE sport_center.sport_membership_payments SET period_start='2026-10-09',updated_at=now() WHERE id=75"),/QA_CANONICAL_BRIDGE_WOULD_FIRE/);
  assert.deepEqual(await snapshot(),initial);
  console.log('PASS_BAYU_CATALOG_TRIGGER_UNSAFE_UPDATED_AT_REFUSED');
  await assert.rejects(q("UPDATE sport_center.accounting_journal_lines SET amount=0 WHERE journal_id=1128"),/POSTED_ACCOUNTING_JOURNAL_LINES_IMMUTABLE/);
  await assert.rejects(q("UPDATE public.accounting_entry_lines SET credit=0 WHERE entry_id=33443"),/IMMUTABILITY_VIOLATION/);
  await q("UPDATE public.financial_periods SET is_closed=true WHERE company_id=1 AND month=9");
  await assert.rejects(run(),/PERIOD_LOCKED|PERIOD LOCK VIOLATION/);
  assert.deepEqual(await snapshot(),initial);
  await q("UPDATE public.financial_periods SET is_closed=false WHERE company_id=1 AND month=9");
  console.log('PASS_BAYU_ACTUAL_SCHEMA_PERIOD_LOCK_AND_IMMUTABILITY');
  // Refuse changed or already reported tax evidence before any write.
  await q("UPDATE public.gl_tax_lines SET is_reported=true WHERE id=3982");
  const reported=await snapshot();
  await assert.rejects(run(),/BAYU_SCHEMA_PUBLIC_TAX_SOURCE/);
  assert.deepEqual(await snapshot(),reported);
  await q("UPDATE public.gl_tax_lines SET is_reported=false WHERE id=3982");
  await q("UPDATE sport_center.tax_transactions SET tax_amount=29729.73 WHERE id=5421");
  const drifted=await snapshot();
  await assert.rejects(run(),/BAYU_SCHEMA_SC_TAX_SOURCE/);
  assert.deepEqual(await snapshot(),drifted);
  await q("UPDATE sport_center.tax_transactions SET tax_amount=29730 WHERE id=5421");
  assert.deepEqual(await snapshot(),initial);
  console.log('PASS_BAYU_REPORTED_AND_DRIFTED_TAX_FAIL_CLOSED');

  // A downstream projection failure is swallowed by the original trigger.
  // The executor must catch the missing projection through readback.
  await q(`CREATE FUNCTION public.qa_reject_projection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'QA_PROJECTION_BLOCK'; END $$;
   CREATE TRIGGER qa_reject_projection BEFORE INSERT ON public.fleet_ledger_entries FOR EACH ROW EXECUTE FUNCTION public.qa_reject_projection()`);
  try{
   await assert.rejects(run(),/BAYU_SCHEMA_PROJECTION_INCOMPLETE/);
   assert.deepEqual(await snapshot(),initial);
  }finally{await q('DROP TRIGGER qa_reject_projection ON public.fleet_ledger_entries; DROP FUNCTION public.qa_reject_projection()')}
  console.log('PASS_BAYU_ACTUAL_SCHEMA_PROJECTION_FAILURE_ROLLBACK');
  // Force the last booking-notes mutation to fail AFTER both real-name
  // reversals have posted. Every row in the full snapshot must roll back.
  await q(`CREATE FUNCTION sport_center.qa_reject_member_remap() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'QA_MEMBER_REMAP_BLOCK'; END $$;
   CREATE TRIGGER qa_reject_member_remap BEFORE UPDATE ON sport_center.sport_bookings FOR EACH ROW WHEN(OLD.id=1347) EXECUTE FUNCTION sport_center.qa_reject_member_remap()`);
  try{
   await assert.rejects(run(),/QA_MEMBER_REMAP_BLOCK/);
   assert.deepEqual(await snapshot(),initial);
  }finally{await q('DROP TRIGGER qa_reject_member_remap ON sport_center.sport_bookings; DROP FUNCTION sport_center.qa_reject_member_remap()')}
  console.log('PASS_BAYU_MEMBERSHIP_AND_LEDGER_FULL_ROLLBACK');
  const result=await run();
  assert.ok(result.sportReversalId>1128&&result.publicReversalId>33462);
  assert.equal(result.ownerManualBookingRequired,true);
  assert.equal(result.bookingPaymentId,null);
  assert.equal(result.canonicalVoidQa,true);
  assert.equal(result.taxReversalQa,true);
  assert.equal(result.currentMembershipPreserved,true);
  const h=await q("SELECT id,period_start,period_end,status,payment_date FROM sport_center.sport_membership_payments WHERE membership_id=80 ORDER BY id");
  assert.deepEqual(h.rows,[
   {id:36,period_start:'2026-08-03',period_end:'2026-09-03',status:'confirmed',payment_date:null},
   {id:46,period_start:'2026-09-08',period_end:'2026-10-08',status:'confirmed',payment_date:null},
   {id:51,period_start:'2026-10-09',period_end:'2026-11-09',status:'cancelled',payment_date:null},
   {id:75,period_start:'2026-10-09',period_end:'2026-11-09',status:'confirmed',payment_date:null},
   {id:138,period_start:'2026-12-11',period_end:'2027-01-11',status:'confirmed',payment_date:'2026-12-15'}
  ]);
  const finalHistory=await snapshot();
  const unchangedPayments=x=>x['sport_center.sport_payments'].filter(row=>row.r.id!==540);
  assert.deepEqual(unchangedPayments(finalHistory),unchangedPayments(initial));
  const rejected=finalHistory['sport_center.sport_payments'].find(row=>row.r.id===540);
  assert.deepEqual(rejected,{r:{...initial['sport_center.sport_payments'].find(row=>row.r.id===540).r,status:'rejected'}});
  // Exercise both existing SC reporting interpretations, plus public GL totals.
  const taxReport=await q(`SELECT
    (SELECT COALESCE(sum(tax_amount),0) FROM sport_center.tax_transactions WHERE transaction_type='original' AND status<>'reversed')::text sc_summary,
    (SELECT COALESCE(sum(tax_amount),0) FROM sport_center.tax_transactions WHERE transaction_date LIKE '2026-09%')::text sc_period,
    (SELECT COALESCE(sum(tax_amount),0) FROM public.gl_tax_lines WHERE period='2026-09' AND company_id=1 AND tax_type='PPN_OUT')::text public_period,
    (SELECT COALESCE(sum(tax_amount),0) FROM sport_center.tax_transactions WHERE reference_id=540)::text duplicate_sc_net,
    (SELECT COALESCE(sum(tax_amount),0) FROM public.gl_tax_lines WHERE accounting_entry_id IN(33462,$1))::text duplicate_public_net`,[result.publicReversalId]);
  assert.deepEqual(Object.fromEntries(Object.entries(taxReport.rows[0]).map(([k,v])=>[k,Number(v)])),{sc_summary:29730,sc_period:29730,public_period:29730,duplicate_sc_net:0,duplicate_public_net:0});
  const gl=await q(`SELECT account_id,sum(debit-credit)::numeric AS net FROM public.accounting_entry_lines WHERE entry_id IN(33462,$1) GROUP BY account_id ORDER BY account_id`,[result.publicReversalId]);
  assert.equal(gl.rows.length,3);
  assert.ok(gl.rows.every(r=>Number(r.net)===0));
  console.log('PASS_BAYU_DUPLICATE_VOID_LINK_AND_TAX_OFFSET_KEEP_46');

  assert.deepEqual(finalHistory['sport_center.sport_memberships'],initial['sport_center.sport_memberships']);
  for(const [table,id] of [['sport_center.sport_membership_payments',138],['sport_center.sport_bookings',1890]]){
   assert.deepEqual(finalHistory[table].filter(x=>x.r.id===id),initial[table].filter(x=>x.r.id===id));
  }
  console.log('PASS_BAYU_ACTIVE_138_AND_SETTLED_75_UNCHANGED');
  for(const t of ['sport_center.sport_memberships','sport_center.sport_membership_payments','sport_center.sport_bookings']){
   const unrelated=x=>x[t].filter(row=>row.r.membership_id===81||(t.endsWith('sport_memberships')&&row.r.id===81));
   assert.deepEqual(unrelated(finalHistory),unrelated(initial));
  }
  console.log('PASS_BAYU_MEMBER_HISTORY_REMAP_WITHOUT_NOVEMBER_BOOKING');

  const r=await q("SELECT (SELECT status FROM sport_center.accounting_journals WHERE id=$1) sc,(SELECT status FROM public.accounting_entries WHERE id=$2) pub",[result.sportReversalId,result.publicReversalId]);
  assert.deepEqual(r.rows[0],{sc:'posted',pub:'posted'});
  const final=await snapshot();
  await assert.rejects(run(),/BAYU_SCHEMA_REPLAY/);
  assert.deepEqual(await snapshot(),final);
  console.log('PASS_BAYU_ACTUAL_SCHEMA_DRAFT_POST_AND_REPLAY');
 }finally{await pool.end()}
});
