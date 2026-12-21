-- Source-only DEV candidate: canonical invoice binding, dual-ledger receipt and isolation from legacy billing.
-- Apply only after separate schema and finance review. No data migration.
BEGIN;
CREATE TABLE sport_center.corporate_gym_invoice_bindings (
  finance_request_id integer PRIMARY KEY REFERENCES sport_center.corporate_gym_finance_requests(id) ON DELETE RESTRICT,
  invoice_id integer NOT NULL UNIQUE REFERENCES sport_center.company_invoices(id) ON DELETE RESTRICT,
  issued_by integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  issued_on date NOT NULL,
  due_on date NOT NULL CHECK(due_on>=issued_on),
  review_revision text NOT NULL CHECK(length(review_revision)=64),
  gross_amount bigint NOT NULL CHECK(gross_amount>0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sport_center.corporate_gym_invoice_postings (
  finance_request_id integer PRIMARY KEY REFERENCES sport_center.corporate_gym_invoice_bindings(finance_request_id) ON DELETE RESTRICT,
  public_entry_id integer NOT NULL UNIQUE REFERENCES public.accounting_entries(id) ON DELETE RESTRICT,
  local_journal_id integer NOT NULL UNIQUE REFERENCES sport_center.accounting_journals(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE sport_center.corporate_gym_invoice_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_invoice_postings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sport_center.corporate_gym_invoice_bindings,sport_center.corporate_gym_invoice_postings FROM PUBLIC,anon,authenticated,sport_center_app;
GRANT SELECT,INSERT ON sport_center.corporate_gym_invoice_bindings,sport_center.corporate_gym_invoice_postings TO sport_center_app;
CREATE POLICY cg_binding_read ON sport_center.corporate_gym_invoice_bindings FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_binding_insert ON sport_center.corporate_gym_invoice_bindings FOR INSERT TO sport_center_app WITH CHECK(true);
CREATE POLICY cg_posting_read ON sport_center.corporate_gym_invoice_postings FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_posting_insert ON sport_center.corporate_gym_invoice_postings FOR INSERT TO sport_center_app WITH CHECK(true);
-- Security definer only reads the protected binding registry and raises on a
-- legacy mutation. Fixed search path; no dynamic SQL and no result exposure.
CREATE FUNCTION sport_center.guard_corporate_gym_invoice_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $$
DECLARE old_id integer; new_id integer;
BEGIN
  IF TG_TABLE_NAME='company_invoices' THEN
    IF TG_OP<>'INSERT' THEN old_id=OLD.id; END IF;
    IF TG_OP<>'DELETE' THEN new_id=NEW.id; END IF;
  ELSIF TG_TABLE_NAME='company_invoice_items' THEN
    IF TG_OP<>'INSERT' THEN old_id=OLD.invoice_id; END IF;
    IF TG_OP<>'DELETE' THEN new_id=NEW.invoice_id; END IF;
  ELSIF TG_TABLE_NAME='sport_bookings' THEN
    IF TG_OP<>'INSERT' THEN old_id=OLD.company_invoice_id; END IF;
    IF TG_OP<>'DELETE' THEN new_id=NEW.company_invoice_id; END IF;
  ELSE RAISE EXCEPTION 'CG_UNEXPECTED_TRIGGER_TABLE'; END IF;
  IF EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b
    WHERE b.invoice_id=old_id OR b.invoice_id=new_id) THEN
    RAISE EXCEPTION 'CG_INVOICE_IMMUTABLE_USE_OFFICIAL_FINANCE_ROUTE' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
REVOKE ALL ON FUNCTION sport_center.guard_corporate_gym_invoice_mutation() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER cg_invoice_guard BEFORE UPDATE OR DELETE ON sport_center.company_invoices
FOR EACH ROW EXECUTE FUNCTION sport_center.guard_corporate_gym_invoice_mutation();
CREATE TRIGGER cg_item_guard BEFORE INSERT OR UPDATE OR DELETE ON sport_center.company_invoice_items
FOR EACH ROW EXECUTE FUNCTION sport_center.guard_corporate_gym_invoice_mutation();
CREATE TRIGGER cg_booking_guard BEFORE INSERT OR UPDATE OF company_invoice_id ON sport_center.sport_bookings
FOR EACH ROW EXECUTE FUNCTION sport_center.guard_corporate_gym_invoice_mutation();
-- Prevent committing a binding without both transactional accounting references.
CREATE FUNCTION sport_center.guard_corporate_gym_invoice_posting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_postings p WHERE p.finance_request_id=NEW.finance_request_id)
 THEN RAISE EXCEPTION 'CG_INVOICE_POSTING_RECEIPT_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION sport_center.guard_corporate_gym_invoice_posting() FROM PUBLIC,anon,authenticated;
CREATE CONSTRAINT TRIGGER cg_binding_requires_posting AFTER INSERT ON sport_center.corporate_gym_invoice_bindings
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sport_center.guard_corporate_gym_invoice_posting();
-- Existing backend grants remain the ceiling. Add scoped visibility/projection
-- policies only to the already deployed RLS tables; no new grants to shared data.
CREATE POLICY cg_period_read ON public.financial_periods FOR SELECT TO sport_center_app USING(company_id=1);
CREATE POLICY cg_period_lock_read ON public.accounting_period_locks FOR SELECT TO sport_center_app USING(company_id IN (0,1));
CREATE POLICY cg_closing_read ON public.financial_closings FOR SELECT TO sport_center_app USING(company_id=1);
CREATE POLICY cg_ledger_read ON public.fleet_ledger_entries FOR SELECT TO sport_center_app USING(
  company_id=1 AND source_type='sport_center_invoice' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.invoice_id=fleet_ledger_entries.source_id));
CREATE POLICY cg_ledger_insert ON public.fleet_ledger_entries FOR INSERT TO sport_center_app WITH CHECK(
  company_id=1 AND source_type='sport_center_invoice' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.invoice_id=fleet_ledger_entries.source_id));
COMMIT;
