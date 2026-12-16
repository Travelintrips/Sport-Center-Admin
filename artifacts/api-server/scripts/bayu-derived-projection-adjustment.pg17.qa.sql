-- Synthetic disposable PG17 test only. No application tables, no actual
-- case data, no schema migration. All temporary objects roll back.
\set ON_ERROR_STOP on
SHOW server_version;
BEGIN;
CREATE TEMP TABLE qa_fleet(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,ref text NOT NULL,kind text NOT NULL,account_id integer NOT NULL,debit numeric(14,2) NOT NULL,credit numeric(14,2) NOT NULL,UNIQUE(ref,kind,account_id),CHECK(debit>=0 AND credit>=0 AND NOT(debit>0 AND credit>0)));
CREATE TEMP TABLE qa_public_lines(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,ref text NOT NULL,account_id integer NOT NULL,debit numeric(14,2) NOT NULL,credit numeric(14,2) NOT NULL);
CREATE FUNCTION pg_temp.qa_project() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  INSERT INTO qa_fleet(ref,kind,account_id,debit,credit)
  VALUES(NEW.ref,'generic',NEW.account_id,NEW.debit,NEW.credit);
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER qa_project_insert AFTER INSERT ON qa_public_lines FOR EACH ROW EXECUTE FUNCTION pg_temp.qa_project();
INSERT INTO qa_fleet(ref,kind,account_id,debit,credit) VALUES
 ('valid','original',49098,300000,0),('valid','original',49109,0,29730),('valid','original',72354,0,270270),
 ('duplicate','original',49098,300000,0),('duplicate','original',49109,0,29730),('duplicate','original',72354,0,270270);
INSERT INTO qa_public_lines(ref,account_id,debit,credit) VALUES
 ('same-correction',75590,0,300000),('same-correction',49109,29730,0),('same-correction',72354,270270,0);
CREATE TEMP TABLE qa_before AS SELECT * FROM qa_fleet;
DO $fn$ BEGIN
 IF (SELECT count(*) FROM qa_fleet WHERE ref='same-correction' AND kind='generic')<>3 THEN RAISE EXCEPTION 'GENERIC_PROJECTION_NOT_3'; END IF;
 IF NOT EXISTS (SELECT account_id FROM qa_fleet WHERE ref IN('duplicate','same-correction') GROUP BY account_id HAVING sum(debit-credit)<>0) THEN RAISE EXCEPTION 'EXPECTED_LEGACY_CLEARING_DIVERGENCE_NOT_OBSERVED'; END IF;
 RAISE NOTICE 'GENERIC_PROJECTION_DIVERGENCE_REPRODUCED';
END; $fn$;
INSERT INTO qa_fleet(ref,kind,account_id,debit,credit) VALUES
 ('same-correction','derived_adjustment',75590,300000,0),
 ('same-correction','derived_adjustment',49098,0,300000);
DO $fn$ BEGIN
 IF EXISTS (SELECT account_id FROM qa_fleet WHERE ref IN('duplicate','same-correction') GROUP BY account_id HAVING sum(debit-credit)<>0) THEN RAISE EXCEPTION 'DUPLICATE_NET_NOT_ZERO'; END IF;
 IF EXISTS ((SELECT * FROM qa_before EXCEPT ALL SELECT * FROM qa_fleet WHERE kind<>'derived_adjustment') UNION ALL (SELECT * FROM qa_fleet WHERE kind<>'derived_adjustment' EXCEPT ALL SELECT * FROM qa_before)) THEN RAISE EXCEPTION 'ORIGINAL_OR_GENERIC_ROWS_CHANGED'; END IF;
 IF (SELECT count(*) FROM qa_public_lines)<>3 OR (SELECT count(*) FROM qa_fleet WHERE kind='derived_adjustment')<>2 THEN RAISE EXCEPTION 'ADDENDUM_SCOPE_MISMATCH'; END IF;
 BEGIN
 INSERT INTO qa_fleet(ref,kind,account_id,debit,credit) VALUES('same-correction','derived_adjustment',75590,300000,0);
 RAISE EXCEPTION 'SECOND_ADJUSTMENT_ACCEPTED';
 EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'REPLAY_REFUSED'; END;
 IF (SELECT count(*) FROM qa_fleet WHERE kind='derived_adjustment')<>2 THEN RAISE EXCEPTION 'REPLAY_CHANGED_COUNT'; END IF;
 RAISE NOTICE 'APPEND_ONLY_PROJECTION_NET_ZERO';
 RAISE NOTICE 'ORIGINAL_AND_GENERIC_ROWS_IDENTICAL';
 RAISE NOTICE 'NO_SECOND_PUBLIC_ENTRY';
END; $fn$;
ROLLBACK;
SELECT to_regclass('pg_temp.qa_fleet') IS NULL AS rollback_clean;
