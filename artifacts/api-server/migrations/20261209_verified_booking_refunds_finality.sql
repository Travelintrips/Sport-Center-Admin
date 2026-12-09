-- Apply after 20261209_verified_booking_refunds.sql. These guards preserve the
-- verified refund across legacy confirmation, reconciliation and retry paths.
-- Read-only guard lookups run as the trusted migration owner: legacy writers
-- must neither fail on unrelated rows nor evade finality through refund RLS.
-- Keep every lookup schema-qualified, the fixed search_path, and PUBLIC EXECUTE
-- revoked. No writer receives access to refund recipient data through these guards.
BEGIN;

CREATE OR REPLACE FUNCTION sport_center.guard_refunded_booking_status()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, sport_center AS $$
BEGIN
  IF OLD.status::text = 'refunded' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'BOOKING_REFUND_FINAL' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION sport_center.guard_refunded_booking_status() FROM PUBLIC;
DROP TRIGGER IF EXISTS guard_completed_booking_refund ON sport_center.sport_bookings;
CREATE TRIGGER guard_completed_booking_refund BEFORE UPDATE OF status
ON sport_center.sport_bookings FOR EACH ROW
EXECUTE FUNCTION sport_center.guard_refunded_booking_status();

CREATE OR REPLACE FUNCTION sport_center.guard_refunded_payment_source()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, sport_center AS $$
DECLARE v_refunded boolean; v_booking_status text;
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') THEN
    SELECT EXISTS(
      SELECT 1 FROM sport_center.booking_refund_payments p
      JOIN sport_center.booking_refund_requests r ON r.id=p.request_id
      WHERE p.payment_id=OLD.id AND r.status='completed'
    ) INTO v_refunded;
    IF v_refunded AND TG_OP='DELETE' THEN
      RAISE EXCEPTION 'REFUNDED_PAYMENT_SOURCE_IMMUTABLE' USING ERRCODE='23514';
    END IF;
    IF v_refunded AND TG_OP='UPDATE' AND
      ROW(NEW.booking_id,NEW.amount,NEW.status,NEW.payment_method,NEW.payment_type,
          NEW.payment_provider,NEW.provider_name,NEW.provider_reference,NEW.provider_id,
          NEW.provider_order_id,NEW.merchant_trade_no,NEW.provider_trade_no,
          NEW.company_id,NEW.bank_account_id,NEW.paid_at,NEW.confirmed_at)
      IS DISTINCT FROM
      ROW(OLD.booking_id,OLD.amount,OLD.status,OLD.payment_method,OLD.payment_type,
          OLD.payment_provider,OLD.provider_name,OLD.provider_reference,OLD.provider_id,
          OLD.provider_order_id,OLD.merchant_trade_no,OLD.provider_trade_no,
          OLD.company_id,OLD.bank_account_id,OLD.paid_at,OLD.confirmed_at) THEN
      RAISE EXCEPTION 'REFUNDED_PAYMENT_SOURCE_IMMUTABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;

  IF TG_OP='INSERT' OR (TG_OP='UPDATE' AND
    (NEW.booking_id IS DISTINCT FROM OLD.booking_id OR
     (NEW.status::text='confirmed' AND OLD.status::text IS DISTINCT FROM 'confirmed'))) THEN
    -- Serialize a new receipt with refund finalization. A callback that waited
    -- for the booking lock must re-read its committed status before accepting
    -- another payment; unchanged confirmed receipt replays remain read-only.
    SELECT status::text INTO v_booking_status FROM sport_center.sport_bookings
      WHERE id=NEW.booking_id FOR SHARE;
    IF v_booking_status='refunded' THEN
      RAISE EXCEPTION 'BOOKING_REFUND_FINAL' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION sport_center.guard_refunded_payment_source() FROM PUBLIC;
DROP TRIGGER IF EXISTS guard_refunded_payment_source ON sport_center.sport_payments;
CREATE TRIGGER guard_refunded_payment_source BEFORE INSERT OR UPDATE OR DELETE
ON sport_center.sport_payments FOR EACH ROW
EXECUTE FUNCTION sport_center.guard_refunded_payment_source();

CREATE OR REPLACE FUNCTION sport_center.guard_refund_bank_evidence()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, sport_center AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM sport_center.booking_refund_requests
            WHERE bank_mutation_id=OLD.id AND status='completed') THEN
    IF TG_OP='DELETE' THEN
      RAISE EXCEPTION 'REFUND_BANK_EVIDENCE_IMMUTABLE' USING ERRCODE='23514';
    END IF;
    IF (to_jsonb(NEW)-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'updated_at') THEN
      RAISE EXCEPTION 'REFUND_BANK_EVIDENCE_IMMUTABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION sport_center.guard_refund_bank_evidence() FROM PUBLIC;
DROP TRIGGER IF EXISTS guard_refund_bank_evidence ON sport_center.bank_mutations;
CREATE TRIGGER guard_refund_bank_evidence BEFORE UPDATE OR DELETE
ON sport_center.bank_mutations FOR EACH ROW
EXECUTE FUNCTION sport_center.guard_refund_bank_evidence();

-- A delayed legacy mirror sync must not reopen an already refunded booking.
CREATE OR REPLACE FUNCTION sport_center.guard_refunded_booking_mirror()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, sport_center, public AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM sport_center.booking_refund_scope s
            JOIN sport_center.booking_refund_requests r ON r.id=s.request_id
            WHERE s.booking_id=OLD.sc_booking_id AND r.status='completed') THEN
    IF TG_OP='DELETE' THEN
      RAISE EXCEPTION 'REFUNDED_BOOKING_MIRROR_IMMUTABLE' USING ERRCODE='23514';
    END IF;
    IF ROW(NEW.sc_booking_id,NEW.company_id,NEW.status,NEW.payment_status)
       IS DISTINCT FROM ROW(OLD.sc_booking_id,OLD.company_id,OLD.status,OLD.payment_status) THEN
      RAISE EXCEPTION 'REFUNDED_BOOKING_MIRROR_IMMUTABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION sport_center.guard_refunded_booking_mirror() FROM PUBLIC;
DROP TRIGGER IF EXISTS guard_refunded_booking_mirror ON public.sport_bookings;
CREATE TRIGGER guard_refunded_booking_mirror BEFORE UPDATE OR DELETE
ON public.sport_bookings FOR EACH ROW
EXECUTE FUNCTION sport_center.guard_refunded_booking_mirror();

CREATE OR REPLACE FUNCTION sport_center.guard_refunded_payment_mirror()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, sport_center, public AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM sport_center.booking_refund_payments p
            JOIN sport_center.booking_refund_requests r ON r.id=p.request_id
            WHERE p.payment_id=OLD.source_payment_id AND r.status='completed') THEN
    IF TG_OP='DELETE' THEN
      RAISE EXCEPTION 'REFUNDED_PAYMENT_MIRROR_IMMUTABLE' USING ERRCODE='23514';
    END IF;
    IF ROW(NEW.source_payment_id,NEW.company_id,NEW.booking_id,NEW.amount,
           NEW.status,NEW.posting_status,NEW.entry_id)
       IS DISTINCT FROM ROW(OLD.source_payment_id,OLD.company_id,OLD.booking_id,OLD.amount,
                            OLD.status,OLD.posting_status,OLD.entry_id) THEN
      RAISE EXCEPTION 'REFUNDED_PAYMENT_MIRROR_IMMUTABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION sport_center.guard_refunded_payment_mirror() FROM PUBLIC;
DROP TRIGGER IF EXISTS guard_refunded_payment_mirror ON public.sport_payments;
CREATE TRIGGER guard_refunded_payment_mirror BEFORE UPDATE OR DELETE
ON public.sport_payments FOR EACH ROW
EXECUTE FUNCTION sport_center.guard_refunded_payment_mirror();

-- Legacy group editing/merge routes must preserve the canonical scope that was
-- refunded. Notes may still be maintained without changing its financial facts.
CREATE OR REPLACE FUNCTION sport_center.guard_completed_refund_group_header()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, sport_center AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM sport_center.booking_refund_requests
            WHERE group_ref=OLD.group_ref AND status='completed') THEN
    IF TG_OP='DELETE' THEN
      RAISE EXCEPTION 'REFUNDED_BOOKING_GROUP_IMMUTABLE' USING ERRCODE='23514';
    END IF;
    IF (to_jsonb(NEW)-'notes'-'updated_at') IS DISTINCT FROM
       (to_jsonb(OLD)-'notes'-'updated_at') THEN
      RAISE EXCEPTION 'REFUNDED_BOOKING_GROUP_IMMUTABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION sport_center.guard_completed_refund_group_header() FROM PUBLIC;
DROP TRIGGER IF EXISTS guard_completed_refund_group_header ON sport_center.booking_groups;
CREATE TRIGGER guard_completed_refund_group_header BEFORE UPDATE OR DELETE
ON sport_center.booking_groups FOR EACH ROW
EXECUTE FUNCTION sport_center.guard_completed_refund_group_header();

CREATE OR REPLACE FUNCTION sport_center.guard_completed_refund_group_membership()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, sport_center AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.group_ref IS NOT DISTINCT FROM OLD.group_ref THEN RETURN NEW; END IF;
    IF EXISTS(SELECT 1 FROM sport_center.booking_refund_scope s
              JOIN sport_center.booking_refund_requests r ON r.id=s.request_id
              WHERE s.booking_id=OLD.id AND r.status='completed') THEN
      RAISE EXCEPTION 'REFUNDED_BOOKING_GROUP_IMMUTABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.group_ref IS NOT NULL THEN
    -- Finalization holds this header FOR UPDATE. A concurrent session insert or
    -- move waits here, then rechecks the committed refund before joining it.
    PERFORM 1 FROM sport_center.booking_groups WHERE group_ref=NEW.group_ref FOR SHARE;
    IF EXISTS(SELECT 1 FROM sport_center.booking_refund_requests
              WHERE group_ref=NEW.group_ref AND status='completed') THEN
      RAISE EXCEPTION 'REFUNDED_BOOKING_GROUP_IMMUTABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION sport_center.guard_completed_refund_group_membership() FROM PUBLIC;
DROP TRIGGER IF EXISTS guard_completed_refund_group_membership ON sport_center.sport_bookings;
CREATE TRIGGER guard_completed_refund_group_membership BEFORE INSERT OR UPDATE OF group_ref
ON sport_center.sport_bookings FOR EACH ROW
EXECUTE FUNCTION sport_center.guard_completed_refund_group_membership();

COMMIT;
