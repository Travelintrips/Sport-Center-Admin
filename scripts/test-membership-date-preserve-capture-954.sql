\set ON_ERROR_STOP on
BEGIN;
DO $guard$ BEGIN
 IF current_database() <> 'sc954_schedule_isolated' OR to_regnamespace('sport_center') IS NOT NULL
    OR to_regclass('public.company_bank_accounts') IS NOT NULL
 THEN RAISE EXCEPTION 'DISPOSABLE_DATABASE_REQUIRED'; END IF;
END $guard$;
CREATE SCHEMA sport_center;
CREATE TABLE sport_center.sport_bookings (
 id integer PRIMARY KEY, facility_id integer, membership_id integer, membership_payment_id integer,
 group_ref text, company_invoice_id integer, status text, paid_at timestamptz
);
CREATE TABLE sport_center.facility_company_mappings(facility_id integer, company_id integer,is_active boolean,approval_status text);
CREATE TABLE sport_center.payment_settlement_configs (
 id integer PRIMARY KEY, company_id integer,provider_code text,bank_account_id text,rule_version text,
 settlement_delay_business_days integer,mdr_rate numeric,fixed_provider_fee numeric,is_active boolean,
 source text,effective_from date,effective_until date
);
CREATE TABLE sport_center.sport_membership_payments (
 id integer PRIMARY KEY,membership_id integer,status text,payment_method text,amount numeric,payment_date text,
 confirmed_at timestamptz,submitted_at timestamptz,created_at timestamptz,updated_at timestamptz
);
CREATE TABLE sport_center.sport_payments (
 id integer PRIMARY KEY,booking_id integer,source_membership_payment_id integer,company_id integer,
 status text,settlement_status text,payment_provider text,provider_id text,provider_name text,bank_account_id text,
 amount numeric,payment_method text,paid_at timestamptz,confirmed_at timestamptz,created_at timestamptz,
 mdr_rate numeric,mdr_amount numeric,net_amount numeric,settlement_rule_version text,expected_settlement_date date,provider_metadata jsonb
);
CREATE TABLE sport_center.payment_settlement_items(payment_id integer,item_status text);
CREATE TABLE public.company_bank_accounts(id integer,company_id integer,account_number text,is_active boolean);
CREATE TABLE sport_center.payment_business_calendar(calendar_date date,is_business_day boolean);
INSERT INTO sport_center.sport_bookings VALUES (1,1,1,1,NULL,NULL,'confirmed','2026-01-27 12:00+07');
INSERT INTO sport_center.facility_company_mappings VALUES(1,1,true,'OWNER_APPROVED');
INSERT INTO public.company_bank_accounts VALUES(1,1,'synthetic-bank',true);
INSERT INTO sport_center.payment_settlement_configs VALUES
 (1,1,'fixture_provider','synthetic-bank','fixture-old',1,0.003,0,true,'OWNER_APPROVED','2026-01-01','2026-02-01'),
 (2,1,'fixture_provider','synthetic-bank','fixture-new',1,0.007,0,true,'OWNER_APPROVED','2026-02-01',NULL),
 (3,1,'other_provider','other-bank','other',1,0.002,0,true,'OWNER_APPROVED','2026-01-01',NULL);
INSERT INTO sport_center.sport_membership_payments VALUES
 (1,1,'confirmed','transfer',10000,'2026-01-27','2026-01-27 12:00+07','2026-01-27 12:00+07','2026-01-27 12:00+07','2026-01-27 12:00+07');
INSERT INTO sport_center.sport_payments VALUES
 (1,1,1,1,'confirmed','unsettled','fixture_provider','fixture-id','Fixture provider','synthetic-bank',10000,'transfer',
 '2026-01-27 12:00+07','2026-01-27 12:00+07','2026-01-27 12:00+07',0.003,0,10000,'fixture-old','2026-01-28',
 '{"settlement_config_id":1,"capture_marker":"unchanged"}');
-- Actual checked-in internal journal sync and posted-journal guard.
ALTER TABLE sport_center.sport_payments ADD COLUMN provider_reference text,
 ADD COLUMN provider_order_id text, ADD COLUMN merchant_trade_no text, ADD COLUMN provider_trade_no text;
CREATE TABLE sport_center.accounting_journals (
 id integer PRIMARY KEY, payment_id integer, journal_type text, is_reversal boolean,
 status text, payment_method text, payment_provider text, provider_name text, provider_id text,
 bank_account_id text, expected_settlement_date date, settlement_status text, mdr_rate numeric,
 mdr_amount numeric, provider_reference text, provider_order_id text, merchant_trade_no text,
 provider_trade_no text, company_id integer, journal_date date, total_debit numeric, total_credit numeric
);
CREATE TABLE sport_center.fixture_journal_lines (id integer PRIMARY KEY,journal_id integer,debit numeric,credit numeric);
INSERT INTO sport_center.accounting_journals VALUES
 (1,1,'payment_confirmed',false,'posted','transfer','fixture_provider','Fixture provider','fixture-id',
 'synthetic-bank','2026-01-28','unsettled',0.003,0,NULL,NULL,NULL,NULL,1,'2026-01-27',10000,10000);
INSERT INTO sport_center.fixture_journal_lines VALUES(1,1,10000,0),(2,1,0,10000);
-- Optional QRIS fixtures use synthetic amounts and valid historical fee
-- evidence. Both effective schedule versions use the same approved fee.
\if :{?sc954_qris}
UPDATE sport_center.payment_settlement_configs SET
 provider_code='mandiri_direct', mdr_rate=0.007,
 effective_until=CASE WHEN id=1 THEN DATE '2026-01-31' ELSE effective_until END
 WHERE id IN (1,2);
UPDATE sport_center.sport_membership_payments SET payment_method='qris',amount=200000 WHERE id=1;
UPDATE sport_center.sport_payments SET payment_method='qris',payment_provider='mandiri_direct',
 provider_name='Mandiri fixture',amount=200000,mdr_rate=0.007,mdr_amount=1400,net_amount=198600 WHERE id=1;
UPDATE sport_center.accounting_journals SET payment_method='qris',payment_provider='mandiri_direct',
 provider_name='Mandiri fixture',mdr_rate=0.007,mdr_amount=1400,total_debit=200000,total_credit=200000 WHERE id=1;
UPDATE sport_center.fixture_journal_lines SET debit=CASE WHEN id=1 THEN 200000 ELSE 0 END,
 credit=CASE WHEN id=2 THEN 200000 ELSE 0 END;
\if :{?sc954_qris_small}
UPDATE sport_center.sport_membership_payments SET amount=80000 WHERE id=1;
UPDATE sport_center.sport_payments SET amount=80000,mdr_amount=0,net_amount=80000 WHERE id=1;
UPDATE sport_center.accounting_journals SET mdr_amount=0,total_debit=80000,total_credit=80000 WHERE id=1;
UPDATE sport_center.fixture_journal_lines SET debit=CASE WHEN id=1 THEN 80000 ELSE 0 END,
 credit=CASE WHEN id=2 THEN 80000 ELSE 0 END;
\endif
-- Synthetic reproduction of the existing source-MDR threshold predicate.
-- This is a compatibility assertion, not an execution of the batch worker.
DO $qris$ BEGIN
 IF EXISTS (SELECT 1 FROM sport_center.sport_payments WHERE id=1 AND (
    mdr_amount IS DISTINCT FROM CASE WHEN amount<=100000 THEN 0::numeric ELSE round(amount*0.007,2) END
    OR net_amount IS DISTINCT FROM amount-mdr_amount))
 THEN RAISE EXCEPTION 'QRIS_SYNTHETIC_SOURCE_MDR_INVALID'; END IF;
END $qris$;
\endif
\ir patch_posted_accounting_metadata_correction.sql
CREATE TRIGGER fixture_posted_guard BEFORE UPDATE OR DELETE ON sport_center.accounting_journals
 FOR EACH ROW EXECUTE FUNCTION sport_center.guard_posted_accounting_journal();
\ir patch_internal_payment_journal_metadata_sync.sql
-- Model the stricter deployed journal sync scope without copying live definitions.
CREATE FUNCTION sport_center.fixture_no_capture_change_in_schedule_update() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
 IF NEW.provider_metadata IS DISTINCT FROM OLD.provider_metadata THEN
  RAISE EXCEPTION 'FIXTURE_POSTED_JOURNAL_REJECTS_MIXED_METADATA_UPDATE'; END IF;
 RETURN NEW;
END $guard$;
CREATE TRIGGER fixture_no_capture_change_in_schedule_update BEFORE UPDATE OF expected_settlement_date
 ON sport_center.sport_payments FOR EACH ROW EXECUTE FUNCTION sport_center.fixture_no_capture_change_in_schedule_update();
-- This extracted baseline is already checked into the repository as a fixture.
\ir .sc954-membership-baseline.sql
\ir patch_resolve_function.sql
SELECT set_config('sport_center.reviewed_schedule_resolver_md5',
 md5(pg_get_functiondef('sport_center.resolve_and_persist_payment_metadata(integer)'::regprocedure)),true);
\ir patch-settlement-schedule-provenance-954.sql
SELECT set_config('sport_center.reviewed_membership_mirror_md5',
 md5(pg_get_functiondef('sport_center.sync_membership_payment_to_canonical()'::regprocedure)),true);
\ir patch-membership-date-preserve-capture-954.sql
-- Actual checked-in membership and resolver functions; this adapter stands
-- in for the deployed public/accounting trigger, which is a separate gate.
CREATE FUNCTION sport_center.fixture_on_receipt_date_change() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
 PERFORM * FROM sport_center.resolve_and_persist_payment_metadata(NEW.id);
 RETURN NEW;
END $fn$;
CREATE TRIGGER fixture_receipt_date AFTER UPDATE OF paid_at,confirmed_at ON sport_center.sport_payments
 FOR EACH ROW EXECUTE FUNCTION sport_center.fixture_on_receipt_date_change();
CREATE TRIGGER fixture_membership AFTER UPDATE ON sport_center.sport_membership_payments
 FOR EACH ROW EXECUTE FUNCTION sport_center.sync_membership_payment_to_canonical();

DO $tests$
DECLARE target date; original jsonb; snap jsonb; member_snap jsonb; booking_snap jsonb; journal_original jsonb; journal_snap jsonb; lines_original jsonb;
BEGIN
 SELECT to_jsonb(p)-ARRAY['paid_at','confirmed_at','settlement_rule_version','expected_settlement_date','provider_metadata']
 INTO original FROM sport_center.sport_payments p WHERE id=1;
 SELECT to_jsonb(j)-'expected_settlement_date' INTO journal_original FROM sport_center.accounting_journals j WHERE id=1;
 SELECT jsonb_agg(to_jsonb(l) ORDER BY id) INTO lines_original FROM sport_center.fixture_journal_lines l;
 PERFORM set_config('sport_center.allow_posted_payment_metadata_correction','on',true);
 PERFORM set_config('sport_center.allow_posted_accounting_metadata_correction','on',true);
 FOREACH target IN ARRAY ARRAY[DATE '2026-02-03',DATE '2026-02-03',DATE '2026-01-27'] LOOP
  UPDATE sport_center.sport_bookings SET paid_at=(target::text||' 12:00+07')::timestamptz WHERE id=1;
  UPDATE sport_center.sport_payments SET paid_at=(target::text||' 12:00+07')::timestamptz,confirmed_at=(target::text||' 12:00+07')::timestamptz WHERE id=1;
  UPDATE sport_center.sport_membership_payments SET payment_date=target::text,confirmed_at=(target::text||' 12:00+07')::timestamptz,updated_at=now() WHERE id=1;
  IF (SELECT to_jsonb(p)-ARRAY['paid_at','confirmed_at','settlement_rule_version','expected_settlement_date','provider_metadata'] FROM sport_center.sport_payments p WHERE id=1) IS DISTINCT FROM original
   OR NOT EXISTS (SELECT 1 FROM sport_center.sport_payments p WHERE id=1
     AND p.provider_metadata-'settlement_schedule'='{"settlement_config_id":1,"capture_marker":"unchanged"}'::jsonb
     AND p.provider_metadata->'settlement_schedule'->>'config_id'=CASE WHEN target>=DATE '2026-02-01' THEN '2' ELSE '1' END)
   OR (SELECT count(*) FROM sport_center.sport_payments)<>1 THEN RAISE EXCEPTION 'MEMBERSHIP_CAPTURE_CHANGED'; END IF;
  IF (SELECT to_jsonb(j)-'expected_settlement_date' FROM sport_center.accounting_journals j WHERE id=1) IS DISTINCT FROM journal_original
   OR NOT EXISTS (SELECT 1 FROM sport_center.accounting_journals j JOIN sport_center.sport_payments p ON p.id=j.payment_id WHERE j.id=1 AND j.expected_settlement_date=p.expected_settlement_date)
   OR (SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM sport_center.fixture_journal_lines l) IS DISTINCT FROM lines_original
  THEN RAISE EXCEPTION 'POSTED_JOURNAL_OR_LINES_CHANGED'; END IF;
  IF EXISTS (SELECT 1 FROM sport_center.sport_payments WHERE id=1 AND payment_method='qris' AND
     (mdr_amount IS DISTINCT FROM CASE WHEN amount<=100000 THEN 0::numeric ELSE round(amount*0.007,2) END OR net_amount IS DISTINCT FROM amount-mdr_amount))
   THEN RAISE EXCEPTION 'QRIS_CAPTURE_OR_SOURCE_MDR_CHANGED'; END IF;
 END LOOP;
 SELECT to_jsonb(p) INTO snap FROM sport_center.sport_payments p WHERE id=1;
 SELECT to_jsonb(m) INTO member_snap FROM sport_center.sport_membership_payments m WHERE id=1;
 SELECT to_jsonb(b) INTO booking_snap FROM sport_center.sport_bookings b WHERE id=1;
 SELECT to_jsonb(j) INTO journal_snap FROM sport_center.accounting_journals j WHERE id=1;
 BEGIN
  UPDATE sport_center.accounting_journals SET total_debit=42 WHERE id=1;
  RAISE EXCEPTION 'UNEXPECTED_POSTED_FINANCIAL_CHANGE';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE 'POSTED_ACCOUNTING_JOURNAL_FINANCIAL_FIELDS_IMMUTABLE:%' THEN RAISE; END IF;
 END;

 BEGIN
  UPDATE sport_center.sport_membership_payments SET amount=20000 WHERE id=1;
  RAISE EXCEPTION 'UNEXPECTED_AMOUNT_SUCCESS';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'MEMBERSHIP_DATE_CORRECTION_SCOPE' THEN RAISE; END IF;
 END;
 BEGIN
  UPDATE sport_center.sport_membership_payments SET payment_date='2026-02-03',confirmed_at='2026-02-03 12:00+07' WHERE id=1;
  RAISE EXCEPTION 'UNEXPECTED_UNALIGNED_SUCCESS';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'MEMBERSHIP_DATE_CORRECTION_RECEIPT_MISMATCH' THEN RAISE; END IF;
 END;
 INSERT INTO sport_center.payment_settlement_items VALUES (1,'active');
 BEGIN
  UPDATE sport_center.sport_bookings SET paid_at='2026-02-03 12:00+07' WHERE id=1;
  UPDATE sport_center.sport_payments SET paid_at='2026-02-03 12:00+07',confirmed_at='2026-02-03 12:00+07' WHERE id=1;
  UPDATE sport_center.sport_membership_payments SET payment_date='2026-02-03',confirmed_at='2026-02-03 12:00+07' WHERE id=1;
  RAISE EXCEPTION 'UNEXPECTED_ACTIVE_SETTLEMENT_SUCCESS';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'MEMBERSHIP_DATE_CORRECTION_RECEIPT_MISMATCH' THEN RAISE; END IF;
 END;
 IF (SELECT to_jsonb(p) FROM sport_center.sport_payments p WHERE id=1) IS DISTINCT FROM snap
    OR (SELECT to_jsonb(m) FROM sport_center.sport_membership_payments m WHERE id=1) IS DISTINCT FROM member_snap
    OR (SELECT to_jsonb(b) FROM sport_center.sport_bookings b WHERE id=1) IS DISTINCT FROM booking_snap
    OR (SELECT to_jsonb(j) FROM sport_center.accounting_journals j WHERE id=1) IS DISTINCT FROM journal_snap
 THEN RAISE EXCEPTION 'MEMBERSHIP_FAILURE_ROLLBACK_MISMATCH'; END IF;
 DELETE FROM sport_center.payment_settlement_items;
 PERFORM set_config('sport_center.allow_posted_payment_metadata_correction','off',true);
 BEGIN
  UPDATE sport_center.sport_membership_payments SET updated_at=now() WHERE id=1;
  RAISE EXCEPTION 'NORMAL_AMBIGUITY_ACCEPTED';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE 'MEMBERSHIP_PAYMENT_PROVIDER_UNRESOLVED:%' THEN RAISE; END IF;
 END;
END $tests$;
ROLLBACK;
\echo SC954_ISOLATED_MEMBERSHIP_CAPTURE_REGRESSION=PASS
\if :{?sc954_qris}
\echo SC954_ISOLATED_QRIS_CAPTURE_REGRESSION=PASS
\endif
