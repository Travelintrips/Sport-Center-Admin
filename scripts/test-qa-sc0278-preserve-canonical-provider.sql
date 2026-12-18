\set ON_ERROR_STOP on
-- Disposable PostgreSQL only. No live DEV/PROD credentials.
BEGIN;
DO $guard$ BEGIN
 IF current_database() <> 'sc1854_date_correction_qa' OR to_regnamespace('sport_center') IS NOT NULL
 THEN RAISE EXCEPTION 'DISPOSABLE_DATABASE_REQUIRED'; END IF;
END $guard$;
CREATE SCHEMA sport_center;
CREATE TABLE sport_center.sport_bookings (
 id integer PRIMARY KEY, order_number text, customer_name text, facility_id integer,
 membership_id integer, membership_payment_id integer, group_ref text,
 company_invoice_id integer, status text, paid_at timestamptz
);
CREATE TABLE sport_center.facility_company_mappings (
 facility_id integer, company_id integer, is_active boolean, approval_status text
);
CREATE TABLE sport_center.payment_settlement_configs (
 id integer, company_id integer, provider_code text, bank_account_id text, rule_version text,
 settlement_delay_business_days integer, mdr_rate numeric, fixed_provider_fee numeric,
 is_active boolean, source text, effective_from date, effective_until date
);
CREATE TABLE sport_center.sport_membership_payments (
 id integer PRIMARY KEY, membership_id integer, status text, payment_method text,
 amount numeric, payment_date text, confirmed_at timestamptz, submitted_at timestamptz,
 created_at timestamptz, updated_at timestamptz
);
CREATE TABLE sport_center.sport_payments (
 id integer PRIMARY KEY, booking_id integer, source_membership_payment_id integer, company_id integer,
 status text, settlement_status text, payment_provider text, provider_id text, bank_account_id text,
 amount numeric, payment_method text, paid_at timestamptz, confirmed_at timestamptz,
 mdr_amount numeric, net_amount numeric, settlement_rule_version text
);
CREATE TABLE sport_center.payment_settlement_items (payment_id integer,item_status text);
INSERT INTO sport_center.sport_bookings VALUES
 (161,'SC-0278','E2E-DEV-synthetic',1,644,3,NULL,NULL,'confirmed','2026-10-29 05:00+00');
INSERT INTO sport_center.facility_company_mappings VALUES (1,1,true,'OWNER_APPROVED');
INSERT INTO sport_center.payment_settlement_configs VALUES
 (4,1,'paylabs','synthetic','rule-a',0,0,0,true,'OWNER_APPROVED','2026-08-10',NULL),
 (11,1,'mandiri_direct','synthetic','rule-b',0,0,0,true,'OWNER_APPROVED','2026-10-03',NULL);
INSERT INTO sport_center.sport_membership_payments VALUES
 (3,644,'confirmed','transfer',300000,'2026-10-29','2026-10-29 05:00+00','2026-10-29 05:00+00','2026-10-29 05:00+00','2026-10-29 05:00+00');
INSERT INTO sport_center.sport_payments VALUES
 (20,161,3,1,'confirmed','unsettled','mandiri_direct','synthetic-ref','synthetic',300000,'transfer',
 '2026-10-29 05:00+00','2026-10-29 05:00+00',0,300000,'receipt-original-rule');

-- Captured reviewed DEV trigger definition: fixture only, never applied live.
CREATE OR REPLACE FUNCTION sport_center.sync_membership_payment_to_canonical()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'sport_center', 'public'
AS $function$
    DECLARE
      v_booking_id integer;
      v_booking_count integer;
      v_facility_id integer;
      v_company_id integer;
      v_company_count integer;
      v_provider_code text;
      v_provider_name text;
      v_external_bank_account_id text;
      v_rule_version text;
      v_settlement_delay integer;
      v_mdr_rate numeric;
      v_fixed_provider_fee numeric;
      v_settlement_config_id integer;
      v_config_count integer;
      v_payment_date date;
      v_expected_settlement_date date;
      v_business_day boolean;
      v_remaining integer;
      v_payment_method text;
      v_provider_id text;
      v_provider_order_id text;
      v_provider_reference text;
      v_reference_number text;
      v_merchant_trade_no text;
      v_mdr_amount numeric(16,2);
      v_net_amount numeric(16,2);
      v_existing_id integer;
      v_existing_count integer;
      v_metadata jsonb;
    BEGIN
      IF LOWER(COALESCE(NEW.status::text, '')) <> 'confirmed' THEN
        RETURN NEW;
      END IF;

      SELECT COUNT(*)::integer, MIN(sb.id), MIN(sb.facility_id)
        INTO v_booking_count, v_booking_id, v_facility_id
        FROM sport_center.sport_bookings sb
       WHERE sb.membership_payment_id = NEW.id;

      IF v_booking_count <> 1 OR v_booking_id IS NULL OR v_facility_id IS NULL THEN
        RAISE EXCEPTION
          'MEMBERSHIP_PAYMENT_BOOKING_UNRESOLVED: payment=% bookings=%',
          NEW.id, v_booking_count;
      END IF;

      SELECT COUNT(*)::integer, MIN(fcm.company_id)
        INTO v_company_count, v_company_id
        FROM sport_center.facility_company_mappings fcm
       WHERE fcm.facility_id = v_facility_id
         AND fcm.is_active = TRUE
         AND fcm.approval_status = 'OWNER_APPROVED';

      IF v_company_count <> 1 OR v_company_id IS NULL THEN
        RAISE EXCEPTION
          'MEMBERSHIP_PAYMENT_COMPANY_UNRESOLVED: payment=% facility=% mappings=%',
          NEW.id, v_facility_id, v_company_count;
      END IF;

      v_payment_method := COALESCE(NULLIF(BTRIM(NEW.payment_method::text), ''), 'Transfer Bank');
      v_payment_date := (
        COALESCE(NEW.confirmed_at, NEW.submitted_at, NEW.created_at, NOW())
        AT TIME ZONE 'Asia/Jakarta'
      )::date;

      /*
       * The membership table has no provider columns.  A provider may only be
       * inferred when exactly one owner-approved settlement rule is active for
       * the resolved company/date.  We never pick "the first" config.
       */
      SELECT COUNT(*)::integer,
             MIN(psc.id),
             MIN(LOWER(BTRIM(psc.provider_code))),
             MIN(NULLIF(BTRIM(psc.bank_account_id::text), '')),
             MIN(psc.rule_version),
             MIN(psc.settlement_delay_business_days),
             MIN(COALESCE(psc.mdr_rate, 0)),
             MIN(COALESCE(psc.fixed_provider_fee, 0))
        INTO v_config_count, v_settlement_config_id, v_provider_code,
             v_external_bank_account_id, v_rule_version,
             v_settlement_delay, v_mdr_rate, v_fixed_provider_fee
        FROM sport_center.payment_settlement_configs psc
       WHERE psc.company_id = v_company_id
         AND psc.is_active = TRUE
         AND psc.source = 'OWNER_APPROVED'
         AND psc.effective_from <= v_payment_date
         AND (psc.effective_until IS NULL OR v_payment_date < psc.effective_until);

      IF v_config_count <> 1
         OR v_provider_code IS NULL
         OR v_external_bank_account_id IS NULL
         OR v_rule_version IS NULL
         OR v_settlement_delay IS NULL THEN
        RAISE EXCEPTION
          'MEMBERSHIP_PAYMENT_PROVIDER_UNRESOLVED: payment=% company=% configs=%',
          NEW.id, v_company_id, v_config_count;
      END IF;

      v_provider_name := v_provider_code;
      v_provider_id := 'sport-membership-payment:' || NEW.id::text;
      v_provider_reference := NULLIF(BTRIM(COALESCE(NEW.mutation_key, NEW.accounting_ref)), '');
      v_reference_number := NULLIF(BTRIM(COALESCE(NEW.accounting_ref, NEW.mutation_key)), '');
      v_provider_order_id := COALESCE(
        NULLIF(BTRIM(NEW.mutation_key), ''),
        NULLIF(BTRIM(NEW.accounting_ref), ''),
        v_provider_id
      );
      v_merchant_trade_no := NULLIF(BTRIM(NEW.accounting_ref), '');

      IF LOWER(v_payment_method) LIKE '%qris%' THEN
        v_mdr_amount := ROUND(
          COALESCE(NEW.amount, 0) * COALESCE(v_mdr_rate, 0)
          + COALESCE(v_fixed_provider_fee, 0),
          2
        );
        -- QRIS settles on H+1 calendar day, including weekends/holidays.
        v_expected_settlement_date := v_payment_date + 1;
      ELSE
        v_mdr_amount := 0;
        v_expected_settlement_date := v_payment_date;
        v_remaining := GREATEST(COALESCE(v_settlement_delay, 0), 0);
        WHILE v_remaining > 0 LOOP
          v_expected_settlement_date := v_expected_settlement_date + 1;
          SELECT COALESCE(pbc.is_business_day, TRUE)
            INTO v_business_day
            FROM sport_center.payment_business_calendar pbc
           WHERE pbc.calendar_date = v_expected_settlement_date;
          IF EXTRACT(ISODOW FROM v_expected_settlement_date) < 6
             AND COALESCE(v_business_day, TRUE) THEN
            v_remaining := v_remaining - 1;
          END IF;
        END LOOP;
      END IF;
      v_net_amount := GREATEST(0, COALESCE(NEW.amount, 0) - v_mdr_amount);

      v_metadata := jsonb_build_object(
        'source_schema', 'sport_center',
        'source_table', 'sport_membership_payments',
        'source_payment_id', NEW.id,
        'membership_id', NEW.membership_id,
        'period_start', NEW.period_start,
        'period_end', NEW.period_end,
        'payment_proof_url', NEW.payment_proof_url,
        'mutation_key', NEW.mutation_key,
        'accounting_ref', NEW.accounting_ref,
        'settlement_config_id', v_settlement_config_id,
        'provider_identity_source', 'owner_approved_settlement_config',
        'provider_id_source', 'sport_membership_payment_id'
      );

      /*
       * Existing direct source rows can predate this bridge. Reuse one exact
       * booking+reference row if present; never silently merge multiple rows.
       */
      SELECT COUNT(*)::integer, MIN(sp.id)
        INTO v_existing_count, v_existing_id
        FROM sport_center.sport_payments sp
       WHERE sp.source_membership_payment_id = NEW.id
          OR (
            v_provider_reference IS NOT NULL
            AND sp.booking_id = v_booking_id
            AND sp.provider_reference = v_provider_reference
          );

      IF v_existing_count > 1 THEN
        RAISE EXCEPTION
          'MEMBERSHIP_PAYMENT_CANONICAL_AMBIGUOUS: payment=% rows=%',
          NEW.id, v_existing_count;
      END IF;

      IF v_existing_count = 1 THEN
        PERFORM set_config('sport_center.allow_nested_payment_mirror', 'on', true);
        UPDATE sport_center.sport_payments
           SET booking_id = v_booking_id,
               amount = NEW.amount,
               proof_url = NEW.payment_proof_url,
               payment_method = v_payment_method,
               status = 'confirmed',
               confirmed_at = COALESCE(NEW.confirmed_at, NEW.submitted_at, NEW.created_at),
               paid_at = COALESCE(NEW.confirmed_at, NEW.submitted_at, NEW.created_at),
               reference_number = v_reference_number,
               payment_provider = v_provider_code::sport_center.payment_provider,
               provider_name = v_provider_name,
               provider_reference = v_provider_reference,
               provider_id = v_provider_id,
               provider_order_id = v_provider_order_id,
               merchant_trade_no = v_merchant_trade_no,
               company_id = v_company_id,
               bank_account_id = v_external_bank_account_id,
               expected_settlement_date = v_expected_settlement_date,
               settlement_rule_version = v_rule_version,
               mdr_rate = COALESCE(v_mdr_rate, 0),
               mdr_amount = v_mdr_amount,
               net_amount = v_net_amount,
               settlement_status = 'unsettled',
               source_membership_payment_id = NEW.id,
               provider_metadata = v_metadata,
               updated_at = NOW()
         WHERE id = v_existing_id;
      ELSE
        PERFORM set_config('sport_center.allow_nested_payment_mirror', 'on', true);
        INSERT INTO sport_center.sport_payments
          (
            booking_id, amount, proof_url, payment_method, status,
            confirmed_at, notes, payment_type, payment_channel,
            reference_number, payment_provider, provider_name,
            provider_reference, provider_id, provider_order_id,
            merchant_trade_no, paid_at, company_id, bank_account_id,
            expected_settlement_date, settlement_rule_version,
            mdr_rate, mdr_amount, settlement_status, source_membership_payment_id,
            net_amount, provider_metadata, created_at, updated_at
          )
        VALUES
          (
            v_booking_id, NEW.amount, NEW.payment_proof_url, v_payment_method, 'confirmed',
            COALESCE(NEW.confirmed_at, NEW.submitted_at, NEW.created_at),
            'Sourced from sport_center.sport_membership_payments #' || NEW.id::text,
            'full_payment', 'membership',
            v_reference_number, v_provider_code::sport_center.payment_provider, v_provider_name,
            v_provider_reference, v_provider_id, v_provider_order_id,
            v_merchant_trade_no,
            COALESCE(NEW.confirmed_at, NEW.submitted_at, NEW.created_at),
            v_company_id, v_external_bank_account_id,
            v_expected_settlement_date, v_rule_version,
            COALESCE(v_mdr_rate, 0), v_mdr_amount, 'unsettled', NEW.id,
            v_net_amount, v_metadata, COALESCE(NEW.created_at, NOW()), NOW()
          )
        ON CONFLICT (source_membership_payment_id)
        WHERE source_membership_payment_id IS NOT NULL
        DO UPDATE SET
          booking_id = EXCLUDED.booking_id,
          amount = EXCLUDED.amount,
          proof_url = EXCLUDED.proof_url,
          payment_method = EXCLUDED.payment_method,
          status = EXCLUDED.status,
          confirmed_at = EXCLUDED.confirmed_at,
          paid_at = EXCLUDED.paid_at,
          reference_number = EXCLUDED.reference_number,
          payment_provider = EXCLUDED.payment_provider,
          provider_name = EXCLUDED.provider_name,
          provider_reference = EXCLUDED.provider_reference,
          provider_id = EXCLUDED.provider_id,
          provider_order_id = EXCLUDED.provider_order_id,
          merchant_trade_no = EXCLUDED.merchant_trade_no,
          company_id = EXCLUDED.company_id,
          bank_account_id = EXCLUDED.bank_account_id,
          expected_settlement_date = EXCLUDED.expected_settlement_date,
          settlement_rule_version = EXCLUDED.settlement_rule_version,
          mdr_rate = EXCLUDED.mdr_rate,
          mdr_amount = EXCLUDED.mdr_amount,
          net_amount = EXCLUDED.net_amount,
          settlement_status = EXCLUDED.settlement_status,
          provider_metadata = EXCLUDED.provider_metadata,
          updated_at = NOW();
      END IF;

      RETURN NEW;
    END;
    $function$

;
CREATE TRIGGER sc0278_fixture_mirror AFTER UPDATE ON sport_center.sport_membership_payments
 FOR EACH ROW EXECUTE FUNCTION sport_center.sync_membership_payment_to_canonical();

DO $baseline$
BEGIN
 BEGIN
  UPDATE sport_center.sport_membership_payments SET payment_date='2026-11-29', confirmed_at='2026-11-29 05:00+00' WHERE id=3;
  RAISE EXCEPTION 'BASELINE_UNEXPECTED_SUCCESS';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE 'MEMBERSHIP_PAYMENT_PROVIDER_UNRESOLVED:%configs=2' THEN RAISE; END IF;
 END;
END $baseline$;

SET LOCAL sport_center.sc0278_reviewed_dev_apply='on';
\ir qa-sc0278-preserve-canonical-provider.sql
DO $tests$
DECLARE
 original_financial jsonb;
 target date;
BEGIN
 SELECT to_jsonb(p)-ARRAY['paid_at','confirmed_at'] INTO original_financial FROM sport_center.sport_payments p WHERE id=20;
 PERFORM set_config('sport_center.allow_posted_payment_metadata_correction','on',true);
 PERFORM set_config('sport_center.sc0278_date_correction_qa','on',true);
 FOREACH target IN ARRAY ARRAY[date '2026-11-29',date '2026-10-29'] LOOP
  UPDATE sport_center.sport_bookings SET paid_at=(target::text||' 12:00+07')::timestamptz WHERE id=161;
  UPDATE sport_center.sport_payments SET paid_at=(target::text||' 12:00+07')::timestamptz,
   confirmed_at=(target::text||' 12:00+07')::timestamptz WHERE id=20;
  UPDATE sport_center.sport_membership_payments SET payment_date=target::text,
   confirmed_at=(target::text||' 12:00+07')::timestamptz,updated_at=now() WHERE id=3;
  IF NOT EXISTS (SELECT 1 FROM sport_center.sport_membership_payments WHERE id=3 AND payment_date=target::text)
   OR (SELECT to_jsonb(p)-ARRAY['paid_at','confirmed_at'] FROM sport_center.sport_payments p WHERE id=20) IS DISTINCT FROM original_financial
   OR (SELECT count(*) FROM sport_center.sport_payments)<>1
  THEN RAISE EXCEPTION 'ROUND_TRIP_MISMATCH'; END IF;
 END LOOP;

 BEGIN
  UPDATE sport_center.sport_membership_payments SET amount=42 WHERE id=3;
  RAISE EXCEPTION 'AMOUNT_UNEXPECTED_SUCCESS';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'SC0278_QA_TRIGGER_SCOPE' THEN RAISE; END IF;
 END;

 INSERT INTO sport_center.payment_settlement_items VALUES(20,'active');
 BEGIN
  UPDATE sport_center.sport_membership_payments SET updated_at=now() WHERE id=3;
  RAISE EXCEPTION 'ACTIVE_SETTLEMENT_UNEXPECTED_SUCCESS';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'SC0278_QA_TRIGGER_RECEIPT_MISMATCH' THEN RAISE; END IF;
 END;
 DELETE FROM sport_center.payment_settlement_items;

 PERFORM set_config('sport_center.sc0278_date_correction_qa','off',true);
 BEGIN
  UPDATE sport_center.sport_membership_payments SET updated_at=now() WHERE id=3;
  RAISE EXCEPTION 'NORMAL_FLOW_UNEXPECTED_SUCCESS';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE 'MEMBERSHIP_PAYMENT_PROVIDER_UNRESOLVED:%configs=2' THEN RAISE; END IF;
 END;
END $tests$;
ROLLBACK;
\echo SC0278_ISOLATED_TRIGGER_REGRESSION=PASS
