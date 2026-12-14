/**
 * Candidate correction executor: a REAL PostgreSQL transaction over a disposable
 * replica ledger, not a production financial operation.
 *
 * This first implementation intentionally accepts only database bayu_exec_ci,
 * schema bayu_dual_qa and NODE_ENV=test. It is not wired to HTTP, DEV shared or
 * PROD; promoting this code requires separate actual-schema and release work.
 */
const allowedName='bayu_exec_ci';
const must=(condition,message)=>{if(!condition)throw Error('BAYU_EXEC_'+message)};
export async function executeBayuCandidateOnIsolatedPg(client, {receiptId=1}={}) {
  must(process.env.NODE_ENV==='test','TEST_ENV_ONLY');
  must(Number.isSafeInteger(receiptId)&&receiptId>0,'BAD_RECEIPT_ID');
  await client.query('BEGIN');
  let committed=false;
  try{
    const namespace=await client.query("SELECT current_database() AS db,to_regnamespace('bayu_dual_qa') IS NOT NULL AS schema_ready");
    must(namespace.rows.length===1&&namespace.rows[0].db===allowedName&&namespace.rows[0].schema_ready===true,'WRONG_DATABASE');
    await client.query("SET LOCAL lock_timeout='4s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",['bayu-80-dual-ledger-qa']);
    const approval=await client.query(
      "SELECT id,scope,merchant_issuer_ref,merchant_acquirer_ref,status,consumed_at FROM bayu_dual_qa.release_evidence WHERE id=$1 FOR UPDATE",
      [receiptId]);
    const a=approval.rows[0];
    must(a?.scope==='SC-BAYU-80-20261214' && a.status==='verified_qa' &&
      a.consumed_at==null && a.merchant_issuer_ref==='611021030026' &&
      a.merchant_acquirer_ref==='630648744192','EVIDENCE_NOT_VERIFIED');
    const sport=await client.query("SELECT id,payment_id,status,is_reversal,amount FROM bayu_dual_qa.sport_journals WHERE id=1128 FOR UPDATE");
    const valid=await client.query("SELECT id,source_payment_id,status,shared_journal_id FROM bayu_dual_qa.public_entries WHERE id IN (33443,33462) ORDER BY id FOR UPDATE");
    const periods=await client.query("SELECT id,status,starts,ends FROM bayu_dual_qa.member_periods WHERE id IN (46,51,75) ORDER BY id FOR UPDATE");
    const bank=await client.query("SELECT ref,amount,allocated_payment_id FROM bayu_dual_qa.bank_claim WHERE ref='611021030026' FOR UPDATE");
    must(sport.rows.length===1 && sport.rows[0].payment_id===540 && sport.rows[0].status==='posted' &&
      sport.rows[0].is_reversal===false && Number(sport.rows[0].amount)===300000,'ORIGINAL_SPORT_DRIFT');
    must(valid.rows.length===2 && valid.rows[0].id===33443 && valid.rows[0].source_payment_id===530 &&
      valid.rows[0].shared_journal_id===8194 && valid.rows[0].status==='posted' &&
      valid.rows[1].id===33462 && valid.rows[1].source_payment_id===540 &&
      valid.rows[1].shared_journal_id===8194 && valid.rows[1].status==='posted','ORIGINAL_PUBLIC_DRIFT');
    must(periods.rows.length===3 && periods.rows[0].id===46 && periods.rows[0].status==='confirmed' &&
      periods.rows[0].starts.toISOString().slice(0,10)==='2026-09-08' &&
      periods.rows[0].ends.toISOString().slice(0,10)==='2026-10-08' &&
      periods.rows[1].id===51 && periods.rows[1].status==='confirmed' &&
      periods.rows[1].starts.toISOString().slice(0,10)==='2026-10-09' &&
      periods.rows[1].ends.toISOString().slice(0,10)==='2026-11-09' &&
      periods.rows[2].id===75 && periods.rows[2].status==='confirmed' &&
      periods.rows[2].starts.toISOString().slice(0,10)==='2026-11-10' &&
      periods.rows[2].ends.toISOString().slice(0,10)==='2026-12-10','ORIGINAL_PERIOD_DRIFT');
    must(bank.rows.length===1&&bank.rows[0].ref==='611021030026'&&Number(bank.rows[0].amount)===300000&&
      bank.rows[0].allocated_payment_id===null,'BANK_CLAIM_CONFLICT');
    const checked=await client.query(
      "SELECT (SELECT count(*) FROM bayu_dual_qa.sport_journals WHERE reversal_of_id=1128)::int sport, "+
      "(SELECT count(*) FROM bayu_dual_qa.public_entries WHERE reversed_from_id=33462)::int public");
    must(checked.rows[0].sport===0&&checked.rows[0].public===0,'ALREADY_REVERSED');
    // Balance alone is insufficient. Check exact source account and amount
    // multisets for both ledgers, including the unrelated valid #46 entry.
    const source=await client.query(`
      WITH expected_sport(journal_id,account_code,side,amount) AS (
        VALUES (1128,'1-1024-CST','debit',300000::numeric),
               (1128,'4-1017-CST','credit',270270.27::numeric),
               (1128,'2-1020-CST','credit',29729.73::numeric)
      ), source_sport AS (
        SELECT journal_id,account_code,side,amount FROM bayu_dual_qa.sport_lines WHERE journal_id=1128
      ), expected_public(entry_id,account_id,debit,credit) AS (
        VALUES (33443,75590,300000::numeric,0::numeric),
               (33443,72354,0::numeric,270270::numeric),
               (33443,49109,0::numeric,29730::numeric),
               (33462,75590,300000::numeric,0::numeric),
               (33462,72354,0::numeric,270270::numeric),
               (33462,49109,0::numeric,29730::numeric)
      ), source_public AS (
        SELECT entry_id,account_id,debit,credit FROM bayu_dual_qa.public_lines WHERE entry_id IN (33443,33462)
      )
      SELECT
        NOT EXISTS(
          (SELECT * FROM expected_sport EXCEPT ALL SELECT * FROM source_sport)
          UNION ALL (SELECT * FROM source_sport EXCEPT ALL SELECT * FROM expected_sport)
        ) AS sport_exact,
        NOT EXISTS(
          (SELECT * FROM expected_public EXCEPT ALL SELECT * FROM source_public)
          UNION ALL (SELECT * FROM source_public EXCEPT ALL SELECT * FROM expected_public)
        ) AS public_exact,
        (SELECT count(*) FROM bayu_dual_qa.public_payments
          WHERE (id=11619 AND entry_id=33443 AND void_entry_id IS NULL)
             OR (id=11628 AND entry_id=33462 AND void_entry_id IS NULL)) AS payment_links
    `);
    must(source.rows[0]?.sport_exact===true && source.rows[0]?.public_exact===true &&
      Number(source.rows[0]?.payment_links)===2,'SOURCE_LINES_DRIFT');
    await client.query("INSERT INTO bayu_dual_qa.sport_journals(id,payment_id,status,reversal_of_id,is_reversal,amount) VALUES(1129,540,'posted',1128,true,300000)");
    await client.query("INSERT INTO bayu_dual_qa.sport_lines(journal_id,account_code,side,amount) SELECT 1129,account_code,CASE WHEN side='debit' THEN 'credit' ELSE 'debit' END,amount FROM bayu_dual_qa.sport_lines WHERE journal_id=1128");
    await client.query("INSERT INTO bayu_dual_qa.public_entries(id,source_payment_id,shared_journal_id,status,reversed_from_id) VALUES(33463,540,8194,'posted',33462)");
    await client.query("INSERT INTO bayu_dual_qa.public_lines(entry_id,account_id,debit,credit) SELECT 33463,account_id,credit,debit FROM bayu_dual_qa.public_lines WHERE entry_id=33462");
    const voidLink=await client.query("UPDATE bayu_dual_qa.public_payments SET void_entry_id=33463 WHERE id=11628 AND entry_id=33462 AND void_entry_id IS NULL RETURNING id");
    must(voidLink.rowCount===1,'PUBLIC_VOID_LINK_FAILED');
    const invalidate=await client.query("UPDATE bayu_dual_qa.member_periods SET status='cancelled' WHERE id=51 AND status='confirmed' RETURNING id");
    const remap=await client.query("UPDATE bayu_dual_qa.member_periods SET starts='2026-10-09',ends='2026-11-09' WHERE id=75 AND starts='2026-11-10' AND ends='2026-12-10' RETURNING id");
    must(invalidate.rowCount===1&&remap.rowCount===1,'MEMBERSHIP_REALLOCATION_FAILED');
    await client.query("INSERT INTO bayu_dual_qa.member_periods(id,starts,ends,status) VALUES(125,'2026-11-10','2026-12-10','confirmed')");
    const claim=await client.query("UPDATE bayu_dual_qa.bank_claim SET allocated_payment_id=125 WHERE ref='611021030026' AND amount=300000 AND allocated_payment_id IS NULL RETURNING ref");
    must(claim.rowCount===1,'NOVEMBER_ALLOCATION_FAILED');
    const proof=await client.query(
      "SELECT (SELECT COALESCE(sum(CASE WHEN side='debit' THEN amount ELSE -amount END),0) FROM bayu_dual_qa.sport_lines WHERE journal_id=1129)::numeric AS sport_net,"+
      "(SELECT COALESCE(sum(debit-credit),0) FROM bayu_dual_qa.public_lines WHERE entry_id=33463)::numeric AS public_net,"+
      "(SELECT count(*) FROM bayu_dual_qa.public_lines WHERE entry_id=33443)::int AS untouched_valid_lines,"+
      "(SELECT count(*) FROM bayu_dual_qa.bank_claim WHERE ref='611021030026' AND allocated_payment_id=125)::int AS bank_claim_count");
    must(Number(proof.rows[0].sport_net)===0 && Number(proof.rows[0].public_net)===0 &&
      proof.rows[0].untouched_valid_lines===3 && proof.rows[0].bank_claim_count===1,'POST_WRITE_READBACK_FAILED');
    const consumed=await client.query("UPDATE bayu_dual_qa.release_evidence SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL RETURNING id",[receiptId]);
    must(consumed.rowCount===1,'RECEIPT_CONSUMPTION_FAILED');
    await client.query('COMMIT'); committed=true;
    return {status:'SANDBOX_CORRECTED',bookingPaymentId:125,
      sportReversalJournalId:1129,publicReversalEntryId:33463,validPublicEntryId:33443};
  }catch(error){
    if(!committed)await client.query('ROLLBACK').catch(()=>{});
    throw error;
  }
}
