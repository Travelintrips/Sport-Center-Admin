\set ON_ERROR_STOP on
-- Disposable PostgreSQL only: schema models the critical ledger invariants.
-- Never point this script at a live environment.
CREATE SCHEMA bayu_e2e;
CREATE TABLE bayu_e2e.member(id int PRIMARY KEY, paid_until date NOT NULL);
CREATE TABLE bayu_e2e.payment(id int PRIMARY KEY, member_id int REFERENCES bayu_e2e.member(id), starts date NOT NULL, ends date NOT NULL, status text NOT NULL, receipt_ref text UNIQUE);
CREATE TABLE bayu_e2e.journal(id int PRIMARY KEY, source_payment int, amount numeric NOT NULL, reversed_from int REFERENCES bayu_e2e.journal(id), is_reversal boolean NOT NULL DEFAULT false);
CREATE UNIQUE INDEX bayu_once_reverse ON bayu_e2e.journal(reversed_from) WHERE is_reversal;
CREATE TABLE bayu_e2e.bank_claim(ref text PRIMARY KEY, amount numeric NOT NULL, allocated_payment_id int UNIQUE REFERENCES bayu_e2e.payment(id));
INSERT INTO bayu_e2e.member VALUES(80,'2026-12-10');
INSERT INTO bayu_e2e.payment VALUES
 (46,80,'2026-09-08','2026-10-08','confirmed','609086145850'),
 (51,80,'2026-10-09','2026-11-09','confirmed',NULL),
 (75,80,'2026-11-10','2026-12-10','confirmed','610057641525');
INSERT INTO bayu_e2e.journal VALUES(1128,51,300000,NULL,false);
INSERT INTO bayu_e2e.bank_claim VALUES('610057641525',300000,75),('611021030026',300000,NULL);
-- A simulated missing bank cross-reference must roll back ALL financial edits.
DO $$ BEGIN
 BEGIN
   INSERT INTO bayu_e2e.journal VALUES(1129,51,-300000,1128,true);
   UPDATE bayu_e2e.payment SET status='duplicate_void' WHERE id=51;
   UPDATE bayu_e2e.payment SET starts='2026-10-09',ends='2026-11-09' WHERE id=75;
   RAISE EXCEPTION 'BANK_CROSS_REFERENCE_NOT_VERIFIED';
 EXCEPTION WHEN raise_exception THEN
   RAISE NOTICE 'PASS_BANK_FAILURE_CAUSES_SUBTRANSACTION_ROLLBACK';
 END;
 IF (SELECT count(*) FROM bayu_e2e.journal WHERE id=1129)<>0
    OR (SELECT status FROM bayu_e2e.payment WHERE id=51)<>'confirmed'
    OR (SELECT starts FROM bayu_e2e.payment WHERE id=75)<>'2026-11-10'::date
 THEN RAISE EXCEPTION 'ATOMIC_ROLLBACK_BROKEN'; END IF;
 RAISE NOTICE 'PASS_NO_PARTIAL_CORRECTION';
END $$;

-- Simulated reversal + period shift + existing-bank-receipt allocation.
-- This is a controlled fixture, NOT a live financial operation.
BEGIN;
SELECT id FROM bayu_e2e.member WHERE id=80 FOR UPDATE;
INSERT INTO bayu_e2e.journal VALUES(1129,51,-300000,1128,true);
UPDATE bayu_e2e.payment SET status='duplicate_void' WHERE id=51 AND status='confirmed';
UPDATE bayu_e2e.payment SET starts='2026-10-09', ends='2026-11-09' WHERE id=75;
INSERT INTO bayu_e2e.payment VALUES(125,80,'2026-11-10','2026-12-10','confirmed','611021030026');
UPDATE bayu_e2e.bank_claim SET allocated_payment_id=125 WHERE ref='611021030026' AND allocated_payment_id IS NULL;
DO $$ BEGIN
 IF (SELECT count(*) FROM bayu_e2e.journal WHERE reversed_from=1128)<>1 THEN RAISE EXCEPTION 'REVERSAL_NOT_UNIQUE'; END IF;
 IF (SELECT sum(amount) FROM bayu_e2e.journal WHERE id IN (1128,1129))<>0 THEN RAISE EXCEPTION 'REVERSAL_NOT_ZERO'; END IF;
 IF (SELECT count(*) FROM bayu_e2e.payment WHERE member_id=80 AND status='confirmed')<>3 THEN RAISE EXCEPTION 'MEMBER_PAYMENT_COUNT_INVALID'; END IF;
 IF EXISTS(SELECT 1 FROM bayu_e2e.payment a JOIN bayu_e2e.payment b ON a.id<b.id AND a.member_id=b.member_id
   WHERE a.status='confirmed' AND b.status='confirmed' AND a.starts<=b.ends AND b.starts<=a.ends) THEN RAISE EXCEPTION 'PAID_PERIOD_OVERLAP'; END IF;
 IF (SELECT count(*) FROM bayu_e2e.bank_claim WHERE ref='611021030026' AND allocated_payment_id=125)<>1 THEN RAISE EXCEPTION 'NOVEMBER_ALLOCATION_NOT_UNIQUE'; END IF;
 RAISE NOTICE 'PASS_ATOMIC_CORRECTION_FINANCIAL_ZERO_SUM';
END $$;
COMMIT;
-- Replaying a correction after commit must reject a second reversal.
DO $$ BEGIN
 BEGIN
  INSERT INTO bayu_e2e.journal VALUES(1130,51,-300000,1128,true);
  RAISE EXCEPTION 'REPLAY_WAS_ALLOWED';
 EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'PASS_REPLAY_REJECTED';
 END;
END $$;
-- The operation can never create a second bank receipt for November.
DO $$ BEGIN
 BEGIN
  INSERT INTO bayu_e2e.bank_claim VALUES('611021030026',300000,125);
  RAISE EXCEPTION 'DUPLICATE_RECEIPT_ALLOWED';
 EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'PASS_BANK_RECEIPT_UNIQUE';
 END;
END $$;
SELECT (SELECT count(*) FROM bayu_e2e.bank_claim WHERE ref='611021030026') AS unique_november_bank_receipts,
 (SELECT count(*) FROM bayu_e2e.journal WHERE reversed_from=1128) AS unique_reversals,
 (SELECT count(*) FROM bayu_e2e.payment WHERE status='confirmed' AND member_id=80) AS confirmed_entitlements;
