import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {executeBayuCandidateOnIsolatedPg} from './bayu-dual-ledger-executor.mjs';

const uri=new URL(process.env.BAYU_EXECUTOR_QA_PG_URL ?? 'postgresql://invalid:invalid@invalid.invalid/invalid');
if(process.env.NODE_ENV!=='test'||uri.hostname!=='127.0.0.1'||
   uri.port!=='55487'||uri.pathname!=='/bayu_exec_ci'||uri.username!=='postgres')
  throw Error('BAYU_EXECUTOR_QA_LOCALHOST_ONLY');
const pool=new pg.Pool({connectionString:uri.toString(),max:2});
const run=async receiptId=>{
 const client=await pool.connect();
 try{return await executeBayuCandidateOnIsolatedPg(client,{receiptId})}
 finally{client.release()}
};
const count=async sql=>(await pool.query(sql)).rows[0];
test('actual executable PG17 sandbox transaction fails closed, commits atomically, rejects replay',async()=>{
 try{
  await assert.rejects(run(99),/BAYU_EXEC_EVIDENCE_NOT_VERIFIED/);
  let countBefore=await count('SELECT (SELECT count(*)::int FROM bayu_dual_qa.sport_journals WHERE reversal_of_id=1128) sport,(SELECT count(*)::int FROM bayu_dual_qa.public_entries WHERE reversed_from_id=33462) public');
  assert.deepEqual(countBefore,{sport:0,public:0});
  await pool.query("INSERT INTO bayu_dual_qa.release_evidence(id,scope,merchant_issuer_ref,merchant_acquirer_ref,status) VALUES(1,'SC-BAYU-80-20261214','611021030026','WRONG','verified_qa')");
  await assert.rejects(run(1),/BAYU_EXEC_EVIDENCE_NOT_VERIFIED/);
  const source=await count("SELECT (SELECT status FROM bayu_dual_qa.member_periods WHERE id=51) p51,(SELECT starts::text FROM bayu_dual_qa.member_periods WHERE id=75) p75");
  assert.deepEqual(source,{p51:'confirmed',p75:'2026-11-10'});
  await pool.query("UPDATE bayu_dual_qa.release_evidence SET merchant_acquirer_ref='630648744192' WHERE id=1");
  // A balanced source could still have the wrong VAT/revenue distribution.
  // Refuse any such drift even when aggregate debit and credit remain equal.
  await pool.query("UPDATE bayu_dual_qa.sport_lines SET amount=270270.26 WHERE journal_id=1128 AND account_code='4-1017-CST'");
  await pool.query("UPDATE bayu_dual_qa.sport_lines SET amount=29729.74 WHERE journal_id=1128 AND account_code='2-1020-CST'");
  await assert.rejects(run(1),/BAYU_EXEC_SOURCE_LINES_DRIFT/);
  await pool.query("UPDATE bayu_dual_qa.sport_lines SET amount=270270.27 WHERE journal_id=1128 AND account_code='4-1017-CST'");
  await pool.query("UPDATE bayu_dual_qa.sport_lines SET amount=29729.73 WHERE journal_id=1128 AND account_code='2-1020-CST'");
  // Protect the valid September #46 posting; even an apparently balanced
  // but misallocated line cannot be silently carried into a correction.
  await pool.query("UPDATE bayu_dual_qa.public_lines SET credit=270269 WHERE entry_id=33443 AND account_id=72354");
  await pool.query("UPDATE bayu_dual_qa.public_lines SET credit=29731 WHERE entry_id=33443 AND account_id=49109");
  await assert.rejects(run(1),/BAYU_EXEC_SOURCE_LINES_DRIFT/);
  await pool.query("UPDATE bayu_dual_qa.public_lines SET credit=270270 WHERE entry_id=33443 AND account_id=72354");
  await pool.query("UPDATE bayu_dual_qa.public_lines SET credit=29730 WHERE entry_id=33443 AND account_id=49109");
  await pool.query("UPDATE bayu_dual_qa.member_periods SET ends='2026-12-09' WHERE id=75");
  await assert.rejects(run(1),/BAYU_EXEC_ORIGINAL_PERIOD_DRIFT/);
  await pool.query("UPDATE bayu_dual_qa.member_periods SET ends='2026-12-10' WHERE id=75");
  await pool.query("UPDATE bayu_dual_qa.bank_claim SET allocated_payment_id=75 WHERE ref='611021030026'");
  await assert.rejects(run(1),/BAYU_EXEC_BANK_CLAIM_CONFLICT/);
  await pool.query("UPDATE bayu_dual_qa.bank_claim SET allocated_payment_id=NULL WHERE ref='611021030026'");
  const noPartial=await count("SELECT (SELECT count(*)::int FROM bayu_dual_qa.sport_journals WHERE reversal_of_id=1128) sport,(SELECT count(*)::int FROM bayu_dual_qa.public_entries WHERE reversed_from_id=33462) public,(SELECT consumed_at FROM bayu_dual_qa.release_evidence WHERE id=1) consumed");
  assert.deepEqual(noPartial,{sport:0,public:0,consumed:null});
  // A real DB trigger fails at the final mutation, after BOTH ledgers,
  // period changes have been written in this transaction.
  // Comparing every row of all eight fixture tables proves full rollback.
  const snapshot=async()=> {
    const tables=['sport_journals','sport_lines','public_entries','public_lines',
      'public_payments','member_periods','bank_claim','release_evidence'];
    const result={};
    for(const table of tables) {
      const q=await pool.query(`SELECT to_jsonb(t) AS row FROM bayu_dual_qa.${table} t ORDER BY to_jsonb(t)::text`);
      result[table]=q.rows.map(x=>x.row);
    }
    return result;
  };
  const beforeFailure=await snapshot();
  await pool.query(`CREATE FUNCTION bayu_dual_qa.reject_receipt_consumption() RETURNS trigger
    LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.consumed_at IS NOT NULL THEN RAISE EXCEPTION 'QA_FINAL_MUTATION_REJECTED'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER qa_final_mutation_fail BEFORE UPDATE ON bayu_dual_qa.release_evidence
    FOR EACH ROW EXECUTE FUNCTION bayu_dual_qa.reject_receipt_consumption();`);
  try {
    await assert.rejects(run(1),/QA_FINAL_MUTATION_REJECTED/);
    assert.deepEqual(await snapshot(),beforeFailure);
  } finally {
    await pool.query('DROP TRIGGER qa_final_mutation_fail ON bayu_dual_qa.release_evidence; DROP FUNCTION bayu_dual_qa.reject_receipt_consumption()');
  }
  console.log('PASS_BAYU_EXECUTOR_FINAL_MUTATION_FULL_ROLLBACK');
  // Two independent sessions attempt the SAME receipt at the same time.
  // The xact advisory lock and receipt lock must yield exactly one commit.
  const race=await Promise.allSettled([run(1),run(1)]);
  const accepted=race.filter(x=>x.status==='fulfilled');
  const rejected=race.filter(x=>x.status==='rejected');
  assert.equal(accepted.length,1);
  assert.equal(rejected.length,1);
  assert.match(String(rejected[0].reason),/BAYU_EXEC_EVIDENCE_NOT_VERIFIED/);
  const receipt=accepted[0].value;
  assert.equal(receipt.status,'SANDBOX_CORRECTED');
  assert.equal(receipt.ownerManualBookingRequired,true);
  assert.equal(receipt.bookingPaymentId,null);
  assert.deepEqual(await snapshot().then(x=>x.bank_claim),beforeFailure.bank_claim);
  console.log('PASS_BAYU_OWNER_MANUAL_BOOKING_NO_AUTO_ALLOCATION');
  console.log('PASS_BAYU_EXECUTOR_CONCURRENT_SINGLE_COMMIT');
  const result=await count(
   "SELECT (SELECT count(*)::int FROM bayu_dual_qa.sport_journals WHERE reversal_of_id=1128) sport,"+
   "(SELECT count(*)::int FROM bayu_dual_qa.public_entries WHERE reversed_from_id=33462) public,"+
   "(SELECT void_entry_id FROM bayu_dual_qa.public_payments WHERE id=11628) duplicate_void,"+
   "(SELECT void_entry_id FROM bayu_dual_qa.public_payments WHERE id=11619) valid_void,"+
   "(SELECT count(*)::int FROM bayu_dual_qa.bank_claim WHERE ref='611021030026' AND allocated_payment_id IS NULL) bank_count,"+
   "(SELECT count(*)::int FROM bayu_dual_qa.release_evidence WHERE consumed_at IS NOT NULL) consumed");
  assert.deepEqual(result,{sport:1,public:1,duplicate_void:33463,valid_void:null,bank_count:1,consumed:1});
  await assert.rejects(run(1),/BAYU_EXEC_EVIDENCE_NOT_VERIFIED/);
  const after=await count('SELECT (SELECT count(*)::int FROM bayu_dual_qa.sport_journals WHERE reversal_of_id=1128) sport,(SELECT count(*)::int FROM bayu_dual_qa.public_entries WHERE reversed_from_id=33462) public');
  assert.deepEqual(after,{sport:1,public:1});
  const valid=await pool.query('SELECT account_id,debit,credit FROM bayu_dual_qa.public_lines WHERE entry_id=33443 ORDER BY account_id');
  assert.equal(valid.rows.length,3);
  assert.deepEqual(valid.rows.map(x=>[x.account_id,Number(x.debit),Number(x.credit)]),
   [[49109,0,29730],[72354,0,270270],[75590,300000,0]]);
  const original=await count("SELECT (SELECT count(*)::int FROM bayu_dual_qa.sport_lines WHERE journal_id=1128) sport_lines,(SELECT count(*)::int FROM bayu_dual_qa.public_lines WHERE entry_id=33462) public_lines");
  assert.deepEqual(original,{sport_lines:3,public_lines:3});
  const periods=await pool.query('SELECT id,starts::text,ends::text,status FROM bayu_dual_qa.member_periods ORDER BY id');
  assert.deepEqual(periods.rows,[
    {id:46,starts:'2026-09-08',ends:'2026-10-08',status:'confirmed'},
    {id:51,starts:'2026-10-09',ends:'2026-11-09',status:'cancelled'},
    {id:75,starts:'2026-10-09',ends:'2026-11-09',status:'confirmed'}
  ]);
  // Replays with another synthetic approval must not bypass source state.
  await pool.query("INSERT INTO bayu_dual_qa.release_evidence(id,scope,merchant_issuer_ref,merchant_acquirer_ref,status) SELECT 2,scope,merchant_issuer_ref,merchant_acquirer_ref,status FROM bayu_dual_qa.release_evidence WHERE id=1");
  const beforeReplay=await snapshot();
  await assert.rejects(run(2),/BAYU_EXEC_ORIGINAL_PERIOD_DRIFT/);
  assert.deepEqual(await snapshot(),beforeReplay);
  console.log('PASS_BAYU_EXECUTOR_NEW_RECEIPT_REPLAY_REFUSED');
 }finally{await pool.end()}
});
