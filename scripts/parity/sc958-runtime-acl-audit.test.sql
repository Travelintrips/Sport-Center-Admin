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
ROLLBACK;
\echo SC958_ACL_FIXTURE_PASS
