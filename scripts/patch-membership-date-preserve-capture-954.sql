-- Issue #954; reviewed manual patch only, not a migration.
-- Apply only with the reviewed schedule resolver patch, a verified baseline,
-- and a separately approved environment. No grants are added.
DO $patch$
DECLARE
 definition text;
 baseline text := current_setting('sport_center.reviewed_membership_mirror_md5',true);
 anchor constant text := '      SELECT COUNT(*)::integer,' || chr(10) || '             MIN(psc.id),';
 date_branch constant text := $body$
      -- The existing admin correction transaction updates the booking and
      -- canonical receipt first. Never infer a new provider/fee from a date.
      -- A transaction flag alone does not authorize or prove a correction.
      IF TG_OP = 'UPDATE' THEN
        IF current_setting('sport_center.allow_posted_payment_metadata_correction',true) = 'on'
           AND OLD.status::text = 'confirmed' AND NEW.status::text = 'confirmed'
        THEN
          IF (to_jsonb(NEW)-ARRAY['payment_date','confirmed_at','updated_at'])
             IS DISTINCT FROM
             (to_jsonb(OLD)-ARRAY['payment_date','confirmed_at','updated_at'])
             OR NEW.confirmed_at IS NULL
             OR NEW.payment_date IS NULL
             OR (NEW.confirmed_at AT TIME ZONE 'Asia/Jakarta')::date::text
                IS DISTINCT FROM NEW.payment_date::text
          THEN
            RAISE EXCEPTION 'MEMBERSHIP_DATE_CORRECTION_SCOPE';
          END IF;

          IF (SELECT count(*) FROM sport_center.sport_payments
               WHERE source_membership_payment_id = NEW.id) <> 1
             OR NOT EXISTS (
               SELECT 1 FROM sport_center.sport_payments p
               JOIN sport_center.sport_bookings b ON b.id=p.booking_id
               WHERE b.id=v_booking_id AND b.membership_payment_id=NEW.id
                 AND b.membership_id=NEW.membership_id
                 AND b.group_ref IS NULL AND b.company_invoice_id IS NULL
                 AND b.status::text='confirmed' AND b.paid_at=NEW.confirmed_at
                 AND p.source_membership_payment_id=NEW.id AND p.company_id=v_company_id
                 AND p.status::text='confirmed' AND p.settlement_status::text='unsettled'
                 AND p.provider_id IS NOT NULL AND p.bank_account_id IS NOT NULL
                 AND p.amount=NEW.amount AND p.payment_method::text=v_payment_method
                 AND p.paid_at=NEW.confirmed_at AND p.confirmed_at=NEW.confirmed_at
                 AND p.provider_metadata->'settlement_schedule'->>'payment_date'=NEW.payment_date::text
                 AND p.provider_metadata->'settlement_schedule'->>'rule_version'=p.settlement_rule_version
                 AND p.provider_metadata->'settlement_schedule'->>'expected_settlement_date'=p.expected_settlement_date::text
                 AND NOT EXISTS (
                   SELECT 1 FROM sport_center.payment_settlement_items i
                   WHERE i.payment_id=p.id AND i.item_status='active'
                 )
             )
          THEN
            RAISE EXCEPTION 'MEMBERSHIP_DATE_CORRECTION_RECEIPT_MISMATCH';
          END IF;
          RETURN NEW;
        END IF;
      END IF;

$body$;
BEGIN
 SELECT pg_get_functiondef('sport_center.sync_membership_payment_to_canonical()'::regprocedure)
 INTO definition;
 IF baseline IS NULL OR baseline !~ '^[0-9a-f]{32}$' OR md5(definition)<>baseline THEN
  RAISE EXCEPTION 'MEMBERSHIP_MIRROR_BASELINE_MISMATCH';
 END IF;
 IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
    OR strpos(definition,'SC0278_QA_TRIGGER_SCOPE')<>0
    OR strpos(definition,'MEMBERSHIP_DATE_CORRECTION_SCOPE')<>0 THEN
  RAISE EXCEPTION 'MEMBERSHIP_MIRROR_ANCHOR_MISMATCH';
 END IF;
 EXECUTE replace(definition,anchor,date_branch||anchor);
END
$patch$;
