\set ON_ERROR_STOP on
-- Purpose-built isolated contract, never a direct production migration.
-- Mimics the exact entry identifiers and differential VAT rounding found in PROD.
CREATE SCHEMA bayu_dual_qa;
CREATE TABLE bayu_dual_qa.sport_journals
 (id integer PRIMARY KEY,payment_id integer,status text NOT NULL,
  reversal_of_id integer REFERENCES bayu_dual_qa.sport_journals(id),is_reversal boolean NOT NULL,
  amount numeric(14,2) NOT NULL);
CREATE UNIQUE INDEX one_sport_reverse ON bayu_dual_qa.sport_journals(reversal_of_id) WHERE is_reversal;
CREATE TABLE bayu_dual_qa.sport_lines
 (journal_id integer REFERENCES bayu_dual_qa.sport_journals(id), account_code text NOT NULL, side text NOT NULL,
  amount numeric(14,2) NOT NULL);
CREATE TABLE bayu_dual_qa.public_entries
 (id integer PRIMARY KEY,source_payment_id integer NOT NULL,shared_journal_id integer NOT NULL,
  status text NOT NULL,reversed_from_id integer REFERENCES bayu_dual_qa.public_entries(id));
CREATE UNIQUE INDEX one_public_reverse ON bayu_dual_qa.public_entries(reversed_from_id) WHERE reversed_from_id IS NOT NULL;
CREATE TABLE bayu_dual_qa.public_lines
 (entry_id integer REFERENCES bayu_dual_qa.public_entries(id),account_id integer NOT NULL,
  debit numeric(14,2) NOT NULL,credit numeric(14,2) NOT NULL);
CREATE TABLE bayu_dual_qa.public_payments
 (id integer PRIMARY KEY,entry_id integer REFERENCES bayu_dual_qa.public_entries(id),
  void_entry_id integer REFERENCES bayu_dual_qa.public_entries(id));
CREATE TABLE bayu_dual_qa.member_periods
 (id integer PRIMARY KEY,starts date NOT NULL,ends date NOT NULL,status text NOT NULL);
INSERT INTO bayu_dual_qa.sport_journals VALUES(1128,540,'posted',NULL,false,300000);
INSERT INTO bayu_dual_qa.sport_lines VALUES
 (1128,'1-1024-CST','debit',300000),
 (1128,'4-1017-CST','credit',270270.27),
 (1128,'2-1020-CST','credit',29729.73);
INSERT INTO bayu_dual_qa.public_entries VALUES
 (33443,530,8194,'posted',NULL),
 (33462,540,8194,'posted',NULL);
INSERT INTO bayu_dual_qa.public_lines VALUES
 (33443,75590,300000,0),(33443,72354,0,270270),(33443,49109,0,29730),
 (33462,75590,300000,0),(33462,72354,0,270270),(33462,49109,0,29730);
INSERT INTO bayu_dual_qa.public_payments VALUES(11619,33443,NULL),(11628,33462,NULL);
INSERT INTO bayu_dual_qa.member_periods VALUES
 (46,'2026-09-08','2026-10-08','confirmed'),
 (51,'2026-10-09','2026-11-09','confirmed'),
 (75,'2026-11-10','2026-12-10','confirmed');

-- Run a *rejected* correction in a PL/pgSQL subtransaction.
-- Missing independent merchant evidence must leave all source ledgers unchanged.
DO $$
BEGIN
 BEGIN
   INSERT INTO bayu_dual_qa.sport_journals VALUES(1129,540,'posted',1128,true,300000);
   INSERT INTO bayu_dual_qa.public_entries VALUES(33463,540,8194,'posted',33462);
   UPDATE bayu_dual_qa.member_periods SET status='cancelled' WHERE id=51;
   RAISE EXCEPTION 'MERCHANT_BANK_CROSS_REFERENCE_REQUIRED';
 EXCEPTION WHEN raise_exception THEN
   RAISE NOTICE 'PASS_BOTH_LEDGERS_ROLLBACK_ON_MISSING_BANK_EVIDENCE';
 END;
 IF EXISTS(SELECT 1 FROM bayu_dual_qa.sport_journals WHERE id=1129)
 OR EXISTS(SELECT 1 FROM bayu_dual_qa.public_entries WHERE id=33463)
 OR (SELECT status FROM bayu_dual_qa.member_periods WHERE id=51)<>'confirmed' THEN
   RAISE EXCEPTION 'PARTIAL_LEDGER_ROLLBACK_DETECTED';
 END IF;
 RAISE NOTICE 'PASS_BOTH_SOURCE_JOURNALS_UNCHANGED_ON_REJECT';
END $$;

-- Model-only validated path. This is NOT permission to run on actual database.
BEGIN;
SELECT id FROM bayu_dual_qa.member_periods WHERE id IN (46,51,75) FOR UPDATE;
INSERT INTO bayu_dual_qa.sport_journals VALUES(1129,540,'posted',1128,true,300000);
INSERT INTO bayu_dual_qa.sport_lines VALUES
 (1129,'4-1017-CST','debit',270270.27),
 (1129,'2-1020-CST','debit',29729.73),
 (1129,'1-1024-CST','credit',300000);
INSERT INTO bayu_dual_qa.public_entries VALUES(33463,540,8194,'posted',33462);
INSERT INTO bayu_dual_qa.public_lines VALUES
 (33463,72354,270270,0),
 (33463,49109,29730,0),
 (33463,75590,0,300000);
UPDATE bayu_dual_qa.public_payments SET void_entry_id=33463 WHERE id=11628 AND entry_id=33462 AND void_entry_id IS NULL;
UPDATE bayu_dual_qa.member_periods SET status='cancelled' WHERE id=51 AND status='confirmed';
UPDATE bayu_dual_qa.member_periods SET starts='2026-10-09',ends='2026-11-09' WHERE id=75;
DO $$
DECLARE sport_amount numeric; public_amount numeric;
BEGIN
 SELECT sum(CASE WHEN side='debit' THEN amount ELSE -amount END)
 INTO sport_amount FROM bayu_dual_qa.sport_lines WHERE journal_id=1129;
 IF sport_amount<>0 THEN RAISE EXCEPTION 'SPORT_REVERSAL_NOT_BALANCED'; END IF;
 SELECT sum(debit-credit) INTO public_amount FROM bayu_dual_qa.public_lines WHERE entry_id=33463;
 IF public_amount<>0 THEN RAISE EXCEPTION 'PUBLIC_REVERSAL_NOT_BALANCED'; END IF;
 IF (SELECT sum(debit-credit) FROM bayu_dual_qa.public_lines WHERE entry_id IN (33462,33463))<>0 THEN
   RAISE EXCEPTION 'PUBLIC_DUPLICATE_NET_NOT_ZERO';END IF;
 IF (SELECT count(*) FROM bayu_dual_qa.public_lines WHERE entry_id=33443)<>3 OR
    (SELECT void_entry_id FROM bayu_dual_qa.public_payments WHERE id=11619) IS NOT NULL THEN
   RAISE EXCEPTION 'VALID_46_PUBLIC_ENTRY_CHANGED';END IF;
 IF (SELECT void_entry_id FROM bayu_dual_qa.public_payments WHERE id=11628)<>33463 THEN
   RAISE EXCEPTION 'DUPLICATE_VOID_ENTRY_NOT_REFERENCED';END IF;
 IF (SELECT starts FROM bayu_dual_qa.member_periods WHERE id=75)<>'2026-10-09'::date THEN
   RAISE EXCEPTION 'OCTOBER_REALLOCATION_MISSING';END IF;
 RAISE NOTICE 'PASS_DUAL_LEDGER_REVERSAL_BALANCED_INDEPENDENT_VAT_ROUNDING';
 RAISE NOTICE 'PASS_VALID_46_PRESERVED_DUPLICATE_51_COMPENSATED';
END $$;
COMMIT;
DO $$
BEGIN
 BEGIN
  INSERT INTO bayu_dual_qa.public_entries VALUES(33464,540,8194,'posted',33462);
  RAISE EXCEPTION 'DUPLICATE_REVERSAL_ALLOWED';
 EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'PASS_DUAL_LEDGER_REPLAY_REJECTED';
 END;
END $$;
