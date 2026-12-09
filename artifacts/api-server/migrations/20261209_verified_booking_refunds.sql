-- Full, verified bank-transfer refund workflow. Requests are operational intent;
-- public.sport_refunds remains the single financial refund receipt ledger.
CREATE TABLE IF NOT EXISTS sport_center.booking_refund_requests (
  id serial PRIMARY KEY,
  booking_id integer NOT NULL REFERENCES sport_center.sport_bookings(id) ON DELETE RESTRICT,
  group_ref text,
  scope_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','voided')),
  amount numeric(14,2) NOT NULL CHECK (amount>0),
  currency text NOT NULL DEFAULT 'IDR' CHECK (currency='IDR'),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  recipient_name text NOT NULL,
  recipient_bank_name text NOT NULL,
  recipient_account_number text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  idempotency_fingerprint text NOT NULL,
  requested_by_user_id integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  requested_by_name text NOT NULL,
  requested_by_role text NOT NULL,
  bank_mutation_id integer UNIQUE REFERENCES sport_center.bank_mutations(id) ON DELETE RESTRICT,
  transfer_reference text,
  proof_url text,
  public_refund_id integer UNIQUE REFERENCES public.sport_refunds(id) ON DELETE RESTRICT,
  refund_number text,
  canonical_entry_ids integer[],
  bank_journal_id text,
  verified_by_user_id integer REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  verified_by_name text,
  verified_by_role text,
  completed_at timestamptz,
  void_reason text,
  voided_by_user_id integer REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  voided_by_name text,
  voided_by_role text,
  voided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_refund_completed_evidence CHECK (
    status<>'completed' OR (public_refund_id IS NOT NULL AND bank_mutation_id IS NOT NULL
      AND nullif(btrim(transfer_reference),'') IS NOT NULL AND nullif(btrim(proof_url),'') IS NOT NULL
      AND verified_by_user_id IS NOT NULL AND completed_at IS NOT NULL AND refund_number IS NOT NULL)),
  CONSTRAINT booking_refund_void_reason CHECK (
    status<>'voided' OR (nullif(btrim(void_reason),'') IS NOT NULL AND voided_by_user_id IS NOT NULL AND voided_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS booking_refund_one_pending_scope
  ON sport_center.booking_refund_requests(scope_key) WHERE status='pending';
CREATE INDEX IF NOT EXISTS booking_refund_queue
  ON sport_center.booking_refund_requests(status,created_at DESC,id DESC);

CREATE TABLE IF NOT EXISTS sport_center.booking_refund_scope (
  request_id integer NOT NULL REFERENCES sport_center.booking_refund_requests(id) ON DELETE RESTRICT,
  booking_id integer NOT NULL REFERENCES sport_center.sport_bookings(id) ON DELETE RESTRICT,
  order_number text NOT NULL,
  initial_status text NOT NULL,
  -- Display allocation of one canonical refund; never an extra payment or journal.
  refund_amount numeric(14,2) NOT NULL CHECK(refund_amount>=0),
  booking_snapshot jsonb NOT NULL,
  PRIMARY KEY(request_id,booking_id)
);
CREATE INDEX IF NOT EXISTS booking_refund_scope_booking ON sport_center.booking_refund_scope(booking_id,request_id);
CREATE TABLE IF NOT EXISTS sport_center.booking_refund_payments (
  request_id integer NOT NULL REFERENCES sport_center.booking_refund_requests(id) ON DELETE RESTRICT,
  payment_id integer NOT NULL REFERENCES sport_center.sport_payments(id) ON DELETE RESTRICT,
  booking_id integer NOT NULL REFERENCES sport_center.sport_bookings(id) ON DELETE RESTRICT,
  amount numeric(14,2) NOT NULL CHECK(amount>0),
  payment_snapshot jsonb NOT NULL,
  payment_fingerprint text NOT NULL,
  reserved boolean NOT NULL DEFAULT true,
  PRIMARY KEY(request_id,payment_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS booking_refund_one_reservation_per_payment
  ON sport_center.booking_refund_payments(payment_id) WHERE reserved;

ALTER TABLE public.sport_refunds
  ADD COLUMN IF NOT EXISTS sc_refund_request_id integer REFERENCES sport_center.booking_refund_requests(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS bank_mutation_id integer REFERENCES sport_center.bank_mutations(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS refund_reference text,
  ADD COLUMN IF NOT EXISTS proof_url text,
  ADD COLUMN IF NOT EXISTS refunded_at timestamptz,
  ADD COLUMN IF NOT EXISTS verified_by_user_id integer REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS source_payment_ids integer[],
  ADD COLUMN IF NOT EXISTS source_booking_ids integer[],
  ADD COLUMN IF NOT EXISTS original_entry_ids integer[],
  ADD COLUMN IF NOT EXISTS recognition_entry_id integer REFERENCES public.accounting_entries(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS outflow_entry_id integer REFERENCES public.accounting_entries(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS bank_journal_id text,
  ADD COLUMN IF NOT EXISTS evidence_snapshot jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS sport_refunds_sc_request_unique ON public.sport_refunds(sc_refund_request_id)
  WHERE sc_refund_request_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sport_refunds_bank_mutation_unique ON public.sport_refunds(bank_mutation_id)
  WHERE sc_refund_request_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sport_refunds_company_transfer_unique
  ON public.sport_refunds(company_id,upper(btrim(refund_reference))) WHERE sc_refund_request_id IS NOT NULL;
ALTER TABLE public.sport_refunds DROP CONSTRAINT IF EXISTS sport_refunds_sc_evidence_required;
ALTER TABLE public.sport_refunds ADD CONSTRAINT sport_refunds_sc_evidence_required CHECK (
  sc_refund_request_id IS NULL OR (company_id IS NOT NULL AND company_id>0 AND refund_amount>0 AND bank_mutation_id IS NOT NULL
    AND nullif(btrim(refund_reference),'') IS NOT NULL AND nullif(btrim(proof_url),'') IS NOT NULL
    AND verified_by_user_id IS NOT NULL AND verified_at IS NOT NULL AND refunded_at IS NOT NULL
    AND source_payment_ids IS NOT NULL AND source_booking_ids IS NOT NULL
    AND cardinality(source_payment_ids)>0 AND cardinality(source_booking_ids)>0
    AND status IN ('pending','completed')
    AND (status<>'completed' OR (recognition_entry_id IS NOT NULL AND outflow_entry_id IS NOT NULL
      AND bank_journal_id IS NOT NULL AND evidence_snapshot IS NOT NULL))));

CREATE OR REPLACE FUNCTION sport_center.guard_completed_booking_refund()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center,public AS $$
BEGIN
  IF TG_TABLE_SCHEMA='public' THEN
    IF OLD.sc_refund_request_id IS NOT NULL AND OLD.status='completed' THEN
      IF TG_OP='DELETE' OR to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
        RAISE EXCEPTION 'REFUND_COMPLETED_RECEIPT_IMMUTABLE' USING ERRCODE='23514';
      END IF;
    END IF;
  ELSE
    IF OLD.status IN ('completed','voided') THEN
      IF TG_OP='DELETE' OR to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
        RAISE EXCEPTION 'REFUND_FINAL_REQUEST_IMMUTABLE' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS booking_refund_request_immutable ON sport_center.booking_refund_requests;
CREATE TRIGGER booking_refund_request_immutable BEFORE UPDATE OR DELETE ON sport_center.booking_refund_requests
  FOR EACH ROW EXECUTE FUNCTION sport_center.guard_completed_booking_refund();
DROP TRIGGER IF EXISTS sport_refund_completed_immutable ON public.sport_refunds;
CREATE TRIGGER sport_refund_completed_immutable BEFORE UPDATE OR DELETE ON public.sport_refunds
  FOR EACH ROW EXECUTE FUNCTION sport_center.guard_completed_booking_refund();

CREATE OR REPLACE FUNCTION sport_center.guard_booking_refund_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $$
DECLARE request_status text;
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT status INTO request_status FROM sport_center.booking_refund_requests WHERE id=NEW.request_id;
    IF request_status IS DISTINCT FROM 'pending' THEN
      RAISE EXCEPTION 'REFUND_SCOPE_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT status INTO request_status FROM sport_center.booking_refund_requests WHERE id=OLD.request_id;
  IF request_status IN ('completed','voided') OR TG_OP='DELETE' THEN
    RAISE EXCEPTION 'REFUND_SCOPE_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='booking_refund_payments' THEN
    IF (to_jsonb(NEW)-'reserved') IS NOT DISTINCT FROM (to_jsonb(OLD)-'reserved')
       AND OLD.reserved AND NOT NEW.reserved AND request_status='pending' THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'REFUND_SCOPE_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514';
END $$;
DROP TRIGGER IF EXISTS booking_refund_scope_immutable ON sport_center.booking_refund_scope;
CREATE TRIGGER booking_refund_scope_immutable BEFORE INSERT OR UPDATE OR DELETE ON sport_center.booking_refund_scope
  FOR EACH ROW EXECUTE FUNCTION sport_center.guard_booking_refund_snapshot();
DROP TRIGGER IF EXISTS booking_refund_payments_immutable ON sport_center.booking_refund_payments;
CREATE TRIGGER booking_refund_payments_immutable BEFORE INSERT OR UPDATE OR DELETE ON sport_center.booking_refund_payments
  FOR EACH ROW EXECUTE FUNCTION sport_center.guard_booking_refund_snapshot();

CREATE OR REPLACE FUNCTION sport_center.guard_refund_bank_journal()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center,public AS $$
DECLARE mutation_id_value integer; journal_id_value text;
BEGIN
  IF TG_OP='DELETE' THEN mutation_id_value:=OLD.mutation_id; journal_id_value:=OLD.journal_id;
  ELSE mutation_id_value:=NEW.mutation_id; journal_id_value:=NEW.journal_id; END IF;
  IF EXISTS (SELECT 1 FROM public.sport_refunds r WHERE r.sc_refund_request_id IS NOT NULL
      AND r.status='completed' AND (r.bank_mutation_id=mutation_id_value OR r.bank_journal_id=journal_id_value))
    OR (TG_OP='UPDATE' AND EXISTS (SELECT 1 FROM public.sport_refunds r
      WHERE r.sc_refund_request_id IS NOT NULL AND r.status='completed'
        AND (r.bank_mutation_id=OLD.mutation_id OR r.bank_journal_id=OLD.journal_id))) THEN
    RAISE EXCEPTION 'REFUND_BANK_JOURNAL_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS refund_bank_journal_immutable ON sport_center.bank_journal_entries;
CREATE TRIGGER refund_bank_journal_immutable BEFORE INSERT OR UPDATE OR DELETE ON sport_center.bank_journal_entries
  FOR EACH ROW EXECUTE FUNCTION sport_center.guard_refund_bank_journal();
REVOKE ALL ON FUNCTION sport_center.guard_completed_booking_refund() FROM PUBLIC;
REVOKE ALL ON FUNCTION sport_center.guard_booking_refund_snapshot() FROM PUBLIC;
REVOKE ALL ON FUNCTION sport_center.guard_refund_bank_journal() FROM PUBLIC;

ALTER TABLE sport_center.booking_refund_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.booking_refund_scope ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.booking_refund_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.booking_refund_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE sport_center.booking_refund_scope FORCE ROW LEVEL SECURITY;
ALTER TABLE sport_center.booking_refund_payments FORCE ROW LEVEL SECURITY;
REVOKE ALL ON sport_center.booking_refund_requests,sport_center.booking_refund_scope,sport_center.booking_refund_payments FROM PUBLIC;
DO $$
DECLARE role_name text; table_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON sport_center.booking_refund_requests,sport_center.booking_refund_scope,sport_center.booking_refund_payments FROM %I',role_name);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sport_center_app') THEN
    FOREACH table_name IN ARRAY ARRAY['booking_refund_requests','booking_refund_scope','booking_refund_payments'] LOOP
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON sport_center.%I TO sport_center_app',table_name);
      EXECUTE format('DROP POLICY IF EXISTS booking_refund_backend ON sport_center.%I',table_name);
      EXECUTE format('CREATE POLICY booking_refund_backend ON sport_center.%I FOR ALL TO sport_center_app USING (true) WITH CHECK (true)',table_name);
    END LOOP;
    GRANT USAGE,SELECT ON SEQUENCE sport_center.booking_refund_requests_id_seq TO sport_center_app;
    GRANT SELECT,INSERT,UPDATE ON public.sport_refunds TO sport_center_app;
    GRANT USAGE,SELECT ON SEQUENCE public.sport_refunds_id_seq TO sport_center_app;
    DROP POLICY IF EXISTS sport_refund_owned_backend ON public.sport_refunds;
    DROP POLICY IF EXISTS sport_refund_backend_read ON public.sport_refunds;
    DROP POLICY IF EXISTS sport_refund_backend_insert ON public.sport_refunds;
    DROP POLICY IF EXISTS sport_refund_backend_update ON public.sport_refunds;
    -- Read legacy receipts too: otherwise a prior external refund becomes
    -- invisible to the same-money reuse check under actual backend RLS.
    CREATE POLICY sport_refund_backend_read ON public.sport_refunds FOR SELECT TO sport_center_app
      USING(sc_refund_request_id IS NOT NULL OR EXISTS(
        SELECT 1 FROM public.sport_bookings mirrored
        JOIN sport_center.sport_bookings source_booking ON source_booking.id=mirrored.sc_booking_id
        WHERE mirrored.id=sport_refunds.booking_id
          AND (sport_refunds.company_id IS NULL OR mirrored.company_id=sport_refunds.company_id)));
    CREATE POLICY sport_refund_backend_insert ON public.sport_refunds FOR INSERT TO sport_center_app
      WITH CHECK(sc_refund_request_id IS NOT NULL);
    CREATE POLICY sport_refund_backend_update ON public.sport_refunds FOR UPDATE TO sport_center_app
      USING(sc_refund_request_id IS NOT NULL) WITH CHECK(sc_refund_request_id IS NOT NULL);
  END IF;
END $$;
