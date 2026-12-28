-- Run only in a newly created disposable database named sc958_acl_isolated.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF current_database() <> 'sc958_acl_isolated' THEN
 RAISE EXCEPTION 'DISPOSABLE_DATABASE_REQUIRED';
 END IF;
END $$;
BEGIN;
CREATE SCHEMA sport_center;
CREATE ROLE sc958_acl_fixture NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS;
CREATE TABLE sport_center.payment_settlement_items(payment_id integer,item_status text,settlement_id integer);
ALTER TABLE sport_center.payment_settlement_items ENABLE ROW LEVEL SECURITY;
INSERT INTO sport_center.payment_settlement_items VALUES (1,'active',1);
GRANT USAGE ON SCHEMA sport_center TO sc958_acl_fixture;
SET LOCAL ROLE sc958_acl_fixture;
DO $$ BEGIN
 IF has_column_privilege(current_user,'sport_center.payment_settlement_items','payment_id','SELECT') THEN
 RAISE EXCEPTION 'UNEXPECTED_COLUMN_GRANT'; END IF;
END $$;
RESET ROLE;
GRANT SELECT(payment_id,item_status,settlement_id) ON sport_center.payment_settlement_items TO sc958_acl_fixture;
SET LOCAL ROLE sc958_acl_fixture;
DO $$ BEGIN
 IF NOT row_security_active('sport_center.payment_settlement_items'::regclass) THEN RAISE EXCEPTION 'RLS_NOT_ACTIVE'; END IF;
 IF EXISTS (SELECT 1 FROM sport_center.payment_settlement_items WHERE payment_id=1 AND item_status='active') THEN RAISE EXCEPTION 'RLS_DEFAULT_DENY_FAILED'; END IF;
END $$;
RESET ROLE;
CREATE POLICY fixture_read ON sport_center.payment_settlement_items FOR SELECT TO sc958_acl_fixture USING(payment_id=1);
SET LOCAL ROLE sc958_acl_fixture;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM sport_center.payment_settlement_items WHERE payment_id=1 AND item_status='active') THEN RAISE EXCEPTION 'FINALITY_EVIDENCE_HIDDEN'; END IF;
 IF has_any_column_privilege(current_user,'sport_center.payment_settlement_items','UPDATE') THEN RAISE EXCEPTION 'UNEXPECTED_WRITE_GRANT'; END IF;
END $$;
RESET ROLE;
CREATE TABLE sport_center.payment_settlement_batches(id integer,status text,bank_mutation_id integer,canonical_bank_mutation_id integer);
ALTER TABLE sport_center.payment_settlement_batches ENABLE ROW LEVEL SECURITY;
INSERT INTO sport_center.payment_settlement_batches VALUES (1,'posted',10,11),(2,'posted',20,21);
GRANT SELECT(id,status,bank_mutation_id,canonical_bank_mutation_id) ON sport_center.payment_settlement_batches TO sc958_acl_fixture;
CREATE POLICY fixture_batch_read ON sport_center.payment_settlement_batches FOR SELECT TO sc958_acl_fixture USING(id=1);
SET LOCAL ROLE sc958_acl_fixture;
DO $batch$ BEGIN
 IF NOT row_security_active('sport_center.payment_settlement_batches'::regclass) THEN RAISE EXCEPTION 'BATCH_RLS_NOT_ACTIVE'; END IF;
 IF NOT EXISTS (SELECT 1 FROM sport_center.payment_settlement_batches WHERE id=1 AND status='posted' AND bank_mutation_id=10 AND canonical_bank_mutation_id=11) THEN RAISE EXCEPTION 'BATCH_FINALITY_HIDDEN'; END IF;
 IF EXISTS (SELECT 1 FROM sport_center.payment_settlement_batches WHERE id=2) THEN RAISE EXCEPTION 'UNRELATED_BATCH_VISIBLE'; END IF;
 IF has_any_column_privilege(current_user,'sport_center.payment_settlement_batches','UPDATE') OR has_any_column_privilege(current_user,'sport_center.payment_settlement_batches','INSERT') OR has_table_privilege(current_user,'sport_center.payment_settlement_batches','DELETE') THEN RAISE EXCEPTION 'BATCH_WRITE_GRANTED'; END IF;
END $batch$;
RESET ROLE;
ROLLBACK;
\echo SC958_ACL_FIXTURE_PASS
