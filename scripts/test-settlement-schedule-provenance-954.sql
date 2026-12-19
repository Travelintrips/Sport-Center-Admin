\set ON_ERROR_STOP on
BEGIN;
DO $guard$ BEGIN
 IF current_database() <> 'sc954_schedule_isolated' OR to_regnamespace('sport_center') IS NOT NULL
    OR to_regclass('public.company_bank_accounts') IS NOT NULL THEN
   RAISE EXCEPTION 'DISPOSABLE_DATABASE_REQUIRED';
 END IF;
END $guard$;
CREATE SCHEMA sport_center;
CREATE TABLE sport_center.sport_payments (
 id integer PRIMARY KEY, booking_id integer, status text, amount numeric, payment_provider text,
 provider_id text, provider_name text, bank_account_id text, company_id integer,
 paid_at timestamptz, confirmed_at timestamptz, created_at timestamptz,
 expected_settlement_date date, settlement_rule_version text, mdr_rate numeric,
 mdr_amount numeric, net_amount numeric, provider_metadata jsonb
);
CREATE TABLE sport_center.sport_bookings(id integer PRIMARY KEY, facility_id integer);
CREATE TABLE sport_center.facility_company_mappings(facility_id integer, company_id integer, is_active boolean, approval_status text);
CREATE TABLE public.company_bank_accounts(id integer, company_id integer, account_number text, is_active boolean);
CREATE TABLE sport_center.payment_settlement_configs(id integer PRIMARY KEY, company_id integer, provider_code text, bank_account_id text, is_active boolean, source text, effective_from date, effective_until date, settlement_delay_business_days integer, rule_version text);
CREATE TABLE sport_center.payment_business_calendar(calendar_date date, is_business_day boolean);
INSERT INTO sport_center.sport_bookings VALUES (1,1);
INSERT INTO sport_center.facility_company_mappings VALUES (1,1,true,'OWNER_APPROVED');
INSERT INTO public.company_bank_accounts VALUES (1,1,'synthetic-bank',true);
INSERT INTO sport_center.payment_settlement_configs VALUES
 (1,1,'fixture_provider','synthetic-bank',true,'OWNER_APPROVED','2026-01-01','2026-01-31',1,'fixture-old'),
 (2,1,'fixture_provider','synthetic-bank',true,'OWNER_APPROVED','2026-02-01',NULL,1,'fixture-new');
INSERT INTO sport_center.sport_payments VALUES
 (1,1,'confirmed',10000,'fixture_provider','fixture-id','Fixture provider','synthetic-bank',1,
 '2026-01-27 12:00+07','2026-01-27 12:00+07','2026-01-27 12:00+07','2026-01-28','fixture-old',0.003,30,9970,
 '{"settlement_config_id":1,"capture_marker":"unchanged"}');
-- Use the repository's actual resolver source. This fixture tests resolver
-- invocation via a date-update trigger adapter, not the entire live mirror.
\ir patch_resolve_function.sql
SELECT set_config('sport_center.reviewed_schedule_resolver_md5',
 md5(pg_get_functiondef('sport_center.resolve_and_persist_payment_metadata(integer)'::regprocedure)),true);
\ir patch-settlement-schedule-provenance-954.sql
CREATE FUNCTION sport_center.fixture_on_date_change() RETURNS trigger LANGUAGE plpgsql AS $trigger$
BEGIN
 PERFORM * FROM sport_center.resolve_and_persist_payment_metadata(NEW.id);
 RETURN NEW;
END $trigger$;
CREATE TRIGGER fixture_date_change AFTER UPDATE OF paid_at,confirmed_at ON sport_center.sport_payments
 FOR EACH ROW EXECUTE FUNCTION sport_center.fixture_on_date_change();

DO $test$
DECLARE target date; expected_id integer; expected_rule text; original jsonb; observed jsonb; meta jsonb; original_md5 text;
BEGIN
 SELECT to_jsonb(p)-ARRAY['paid_at','confirmed_at','expected_settlement_date','settlement_rule_version','provider_metadata']
  INTO original FROM sport_center.sport_payments p WHERE id=1;
 FOREACH target IN ARRAY ARRAY[DATE '2026-01-28',DATE '2026-02-03',DATE '2026-02-03',DATE '2026-01-27'] LOOP
  expected_id:=CASE WHEN target < DATE '2026-02-01' THEN 1 ELSE 2 END;
  expected_rule:=CASE WHEN expected_id=1 THEN 'fixture-old' ELSE 'fixture-new' END;
  UPDATE sport_center.sport_payments SET paid_at=(target::text||' 12:00+07')::timestamptz,
    confirmed_at=(target::text||' 12:00+07')::timestamptz WHERE id=1;
  SELECT to_jsonb(p)-ARRAY['paid_at','confirmed_at','expected_settlement_date','settlement_rule_version','provider_metadata'],provider_metadata
   INTO observed,meta FROM sport_center.sport_payments p WHERE id=1;
  IF observed IS DISTINCT FROM original OR meta-'settlement_schedule' IS DISTINCT FROM '{"settlement_config_id":1,"capture_marker":"unchanged"}'::jsonb
   OR meta->'settlement_schedule' IS DISTINCT FROM jsonb_build_object('config_id',expected_id,'rule_version',expected_rule,'payment_date',target,'expected_settlement_date',target+1)
   OR NOT EXISTS (SELECT 1 FROM sport_center.sport_payments WHERE id=1 AND settlement_rule_version=expected_rule AND expected_settlement_date=target+1)
   OR (SELECT count(*) FROM sport_center.sport_payments)<>1 THEN
   RAISE EXCEPTION 'SCHEDULE_PROVENANCE_OR_FINANCIAL_INVARIANT_FAILED';
  END IF;
 END LOOP;
 INSERT INTO sport_center.payment_settlement_configs VALUES (3,1,'fixture_provider','synthetic-bank',true,'OWNER_APPROVED','2026-02-01',NULL,2,'conflicting');
 SELECT md5(to_jsonb(p)::text) INTO original_md5 FROM sport_center.sport_payments p WHERE id=1;
 BEGIN
  UPDATE sport_center.sport_payments SET paid_at='2026-02-03 12:00+07' WHERE id=1;
  RAISE EXCEPTION 'EXPECTED_CONFLICT_NOT_RAISED';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE 'CANONICAL_PROVIDER_RULE_UNRESOLVED:%conflicting_delays' THEN RAISE; END IF;
 END;
 IF (SELECT md5(to_jsonb(p)::text) FROM sport_center.sport_payments p WHERE id=1) IS DISTINCT FROM original_md5 THEN
  RAISE EXCEPTION 'CONFLICT_ROLLBACK_FAILED';
 END IF;
 -- Unknown provider: remove only derived schedule, retain capture provenance.
 UPDATE sport_center.sport_payments SET payment_provider='unknown' WHERE id=1;
 PERFORM * FROM sport_center.resolve_and_persist_payment_metadata(1);
 IF NOT EXISTS (SELECT 1 FROM sport_center.sport_payments WHERE id=1
   AND provider_metadata='{"settlement_config_id":1,"capture_marker":"unchanged"}'::jsonb
   AND settlement_rule_version IS NULL AND expected_settlement_date IS NULL
   AND mdr_amount=30 AND net_amount=9970) THEN RAISE EXCEPTION 'UNKNOWN_PROVIDER_PROVENANCE_FAILED'; END IF;
END $test$;
ROLLBACK;
\echo SC954_ISOLATED_RESOLVER_REGRESSION=PASS
