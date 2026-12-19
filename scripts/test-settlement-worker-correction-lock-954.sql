\set ON_ERROR_STOP on
DO $guard$ BEGIN
 IF current_database() <> 'sc954_schedule_isolated' OR to_regnamespace('sport_center') IS NOT NULL
 THEN RAISE EXCEPTION 'DISPOSABLE_DATABASE_REQUIRED'; END IF;
END $guard$;
BEGIN;
CREATE SCHEMA sport_center;
CREATE TABLE sport_center.sport_payments (id integer PRIMARY KEY, expected_settlement_date text);
CREATE TABLE sport_center.payment_settlement_items(payment_id integer REFERENCES sport_center.sport_payments(id),item_status text);
INSERT INTO sport_center.sport_payments VALUES (1,'2026-01-28'),(2,'2026-01-28');
-- Minimal worker adapters exercising the actual reviewed lock patch. These
-- are not copies of deployed full batch/money computation functions.
CREATE FUNCTION sport_center.create_payment_settlement_batch(p_settlement_reference text,p_company_id integer,p_provider_code text,p_bank_account_id text,p_settlement_date date,p_payment_ids integer[],p_actor text) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_input_count integer;
BEGIN
 v_input_count := cardinality(p_payment_ids);
 IF v_input_count IS NULL OR v_input_count=0 THEN RAISE EXCEPTION 'EMPTY'; END IF;
 IF EXISTS (SELECT 1 FROM sport_center.payment_settlement_items WHERE payment_id=ANY(p_payment_ids) AND item_status='active') THEN RAISE EXCEPTION 'ACTIVE'; END IF;
 INSERT INTO sport_center.payment_settlement_items SELECT x,'active' FROM unnest(p_payment_ids) x;
 RETURN 1;
END $f$;
CREATE FUNCTION sport_center.create_payment_settlement_batch_legacy(p_settlement_reference text,p_company_id integer,p_provider_code text,p_bank_account_id text,p_settlement_date date,p_payment_ids integer[],p_actor text) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_input_count integer;
BEGIN
 v_input_count := cardinality(p_payment_ids);
 RETURN v_input_count;
END $f$;
CREATE FUNCTION sport_center.create_payment_settlement_supplemental_batch(p_company_id integer,p_provider_code text,p_bank_account_id text,p_settlement_date date,p_base_rule_version text,p_payment_ids integer[],p_actor text) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_input_count integer;
BEGIN
 v_input_count := cardinality(p_payment_ids);
 RETURN v_input_count;
END $f$;
SELECT set_config('sport_center.reviewed_settlement_worker_md5',(
 SELECT jsonb_object_agg(p.proname,md5(pg_get_functiondef(p.oid)))::text
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='sport_center' AND p.proname LIKE 'create_payment_settlement%'),true);
\ir patch-settlement-worker-correction-lock-954.sql
COMMIT;
