-- REVIEW REQUIRED. Manual DEV-only QA patch, not an auto migration.
-- Run only after separate approval and project/role verification.
-- Caller must set sport_center.sc0278_reviewed_dev_apply=on in its transaction.
-- Baseline fingerprint is the exact CST-DEV function observed on 2026-12-18.
DO $patch$
DECLARE
  current_definition text;
  anchor constant text := '      v_provider_name := v_provider_code;';
  -- Insert before provider config selection (not after the ambiguous check).
  config_anchor constant text := '      SELECT COUNT(*)::integer,' || chr(10) ||
             '             MIN(psc.id),';
  qa_branch constant text := $qa$
      IF current_setting('sport_center.sc0278_date_correction_qa', true) = 'on' THEN
        -- An opt-in GUC is not authorization. Verify the exact synthetic
        -- fixture and allow only dates/updated_at to change on membership.
        IF TG_OP <> 'UPDATE' THEN
          RAISE EXCEPTION 'SC0278_QA_TRIGGER_SCOPE';
        END IF;
        IF NEW.id <> 3 OR NEW.membership_id <> 644 OR v_booking_id <> 161
           OR v_company_id <> 1
           OR OLD.status::text <> 'confirmed' OR NEW.status::text <> 'confirmed'
           OR (to_jsonb(NEW) - ARRAY['payment_date','confirmed_at','updated_at'])
              IS DISTINCT FROM
              (to_jsonb(OLD) - ARRAY['payment_date','confirmed_at','updated_at'])
           OR NEW.confirmed_at IS NULL
           OR NEW.payment_date IS NULL
           OR NEW.payment_date::text NOT IN ('2026-10-29','2026-11-29')
           OR (NEW.confirmed_at AT TIME ZONE 'Asia/Jakarta')::date::text
              IS DISTINCT FROM NEW.payment_date::text
           OR current_setting('sport_center.allow_posted_payment_metadata_correction', true)
              IS DISTINCT FROM 'on'
        THEN
          RAISE EXCEPTION 'SC0278_QA_TRIGGER_SCOPE';
        END IF;

        -- The reviewed API updates booking and the canonical receipt first.
        -- Require their dates and identity to match; do not re-select a
        -- provider, insert a mirror, recalculate fees, or touch posted journals.
        IF (SELECT count(*) FROM sport_center.sport_payments
            WHERE source_membership_payment_id = NEW.id) <> 1
           OR NOT EXISTS (
             SELECT 1 FROM sport_center.sport_payments p
             JOIN sport_center.sport_bookings b ON b.id = p.booking_id
             WHERE p.id = 20 AND b.id = 161 AND b.order_number = 'SC-0278'
               AND b.customer_name LIKE 'E2E-DEV-%'
               AND b.membership_payment_id = NEW.id AND b.membership_id = NEW.membership_id
               AND b.group_ref IS NULL AND b.company_invoice_id IS NULL
               AND b.status::text = 'confirmed'
               AND b.paid_at = NEW.confirmed_at
               AND p.source_membership_payment_id = NEW.id
               AND p.company_id = v_company_id
               AND p.status::text = 'confirmed' AND p.settlement_status::text = 'unsettled'
               AND p.payment_provider::text = 'mandiri_direct'
               AND p.provider_id IS NOT NULL AND p.bank_account_id IS NOT NULL
               AND p.amount = NEW.amount
               AND p.payment_method::text = NEW.payment_method::text
               AND p.paid_at = NEW.confirmed_at AND p.confirmed_at = NEW.confirmed_at
           )
           OR EXISTS (
             SELECT 1 FROM sport_center.payment_settlement_items
             WHERE payment_id = 20 AND item_status = 'active'
           )
        THEN
          RAISE EXCEPTION 'SC0278_QA_TRIGGER_RECEIPT_MISMATCH';
        END IF;
        RETURN NEW;
      END IF;

$qa$;
BEGIN
  IF current_setting('sport_center.sc0278_reviewed_dev_apply', true)
        IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'SC0278_QA_EXPLICIT_DEV_APPROVAL_REQUIRED';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM sport_center.sport_bookings b
    JOIN sport_center.sport_payments p ON p.booking_id=b.id
    WHERE b.id=161 AND b.order_number='SC-0278' AND b.customer_name LIKE 'E2E-DEV-%'
      AND b.membership_id=644 AND b.membership_payment_id=3
      AND p.id=20 AND p.source_membership_payment_id=3
      AND p.payment_provider::text='mandiri_direct'
  ) THEN RAISE EXCEPTION 'SC0278_QA_DEV_FIXTURE_REQUIRED'; END IF;
  SELECT pg_get_functiondef('sport_center.sync_membership_payment_to_canonical()'::regprocedure)
    INTO current_definition;
  IF md5(current_definition) <> '110a77b42c7df15d94af47c6e000e9d8'
    OR (length(current_definition)-length(replace(current_definition,config_anchor,''))) <> length(config_anchor)
    OR position(anchor IN current_definition)=0
  THEN RAISE EXCEPTION 'SC0278_QA_TRIGGER_BASELINE_MISMATCH'; END IF;
  EXECUTE replace(current_definition, config_anchor, qa_branch || config_anchor);
END
$patch$;
