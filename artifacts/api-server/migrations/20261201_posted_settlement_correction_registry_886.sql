-- Issue #886: Additive, auditable correction ledger. This DDL has NO data backfill.
-- It does not alter posted journal or settlement item guards.
CREATE TABLE IF NOT EXISTS sport_center.posted_settlement_correction_ledger (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  correction_key text NOT NULL UNIQUE,
  company_id integer NOT NULL,
  source_settlement_id bigint NOT NULL REFERENCES sport_center.payment_settlement_batches(id) ON DELETE RESTRICT,
  source_journal_id integer NOT NULL REFERENCES sport_center.accounting_journals(id) ON DELETE RESTRICT,
  payment_id integer NOT NULL REFERENCES sport_center.sport_payments(id) ON DELETE RESTRICT,
  bank_mutation_id integer NOT NULL REFERENCES public.bank_mutations(id) ON DELETE RESTRICT,
  source_date date NOT NULL,
  target_date date NOT NULL,
  gross_amount numeric(18,2) NOT NULL CHECK (gross_amount > 0),
  mdr_amount numeric(18,2) NOT NULL CHECK (mdr_amount >= 0),
  net_amount numeric(18,2) NOT NULL CHECK (net_amount > 0),
  reverse_journal_id integer NOT NULL UNIQUE REFERENCES sport_center.accounting_journals(id) ON DELETE RESTRICT,
  restate_journal_id integer NOT NULL UNIQUE REFERENCES sport_center.accounting_journals(id) ON DELETE RESTRICT,
  owner_actor text NOT NULL CHECK (length(btrim(owner_actor)) > 0),
  owner_approval_reference text NOT NULL CHECK (length(btrim(owner_approval_reference)) >= 16),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT posted_settlement_correction_payment_once UNIQUE (payment_id),
  CONSTRAINT posted_settlement_correction_batch_payment_once UNIQUE (source_settlement_id,payment_id),
  CONSTRAINT posted_settlement_correction_date_check CHECK (source_date <> target_date),
  CONSTRAINT posted_settlement_correction_amount_check CHECK (gross_amount = net_amount + mdr_amount),
  CONSTRAINT posted_settlement_correction_journals_distinct CHECK (reverse_journal_id <> restate_journal_id)
);
COMMENT ON TABLE sport_center.posted_settlement_correction_ledger IS
  'Append-only correction history for immutable posted QRIS settlement. Entries require two balanced compensating journals. Source posted items/journals remain unchanged.';
CREATE OR REPLACE FUNCTION sport_center.guard_posted_settlement_correction_immutable()
RETURNS trigger LANGUAGE plpgsql
SET search_path TO 'pg_catalog','sport_center'
AS $$
BEGIN
  RAISE EXCEPTION 'POSTED_SETTLEMENT_CORRECTION_IMMUTABLE: %', OLD.correction_key;
END;
$$;
DROP TRIGGER IF EXISTS trg_posted_settlement_correction_immutable
ON sport_center.posted_settlement_correction_ledger;
CREATE TRIGGER trg_posted_settlement_correction_immutable
BEFORE UPDATE OR DELETE ON sport_center.posted_settlement_correction_ledger
FOR EACH ROW EXECUTE FUNCTION sport_center.guard_posted_settlement_correction_immutable();
-- Cross-column journal uniqueness: each financial journal belongs to exactly one
-- compensation row, regardless of whether it is reverse or restate.
-- Serialize the two journal identities before checking for reuse.
CREATE OR REPLACE FUNCTION sport_center.guard_posted_correction_journal_pair()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','sport_center'
AS $qris886$
BEGIN
  PERFORM pg_advisory_xact_lock(88601, LEAST(NEW.reverse_journal_id, NEW.restate_journal_id));
  PERFORM pg_advisory_xact_lock(88601, GREATEST(NEW.reverse_journal_id, NEW.restate_journal_id));
  IF EXISTS (
    SELECT 1 FROM sport_center.posted_settlement_correction_ledger existing
    WHERE existing.reverse_journal_id IN (NEW.reverse_journal_id, NEW.restate_journal_id)
       OR existing.restate_journal_id IN (NEW.reverse_journal_id, NEW.restate_journal_id)
  ) THEN
    RAISE EXCEPTION 'POSTED_CORRECTION_JOURNAL_REUSE_FORBIDDEN';
  END IF;
  RETURN NEW;
END;
$qris886$;
DROP TRIGGER IF EXISTS trg_posted_correction_journal_pair
ON sport_center.posted_settlement_correction_ledger;
CREATE TRIGGER trg_posted_correction_journal_pair
BEFORE INSERT ON sport_center.posted_settlement_correction_ledger
FOR EACH ROW EXECUTE FUNCTION sport_center.guard_posted_correction_journal_pair();

ALTER TABLE sport_center.posted_settlement_correction_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE sport_center.posted_settlement_correction_ledger FROM PUBLIC;
REVOKE ALL ON FUNCTION sport_center.guard_posted_settlement_correction_immutable() FROM PUBLIC;
REVOKE ALL ON FUNCTION sport_center.guard_posted_correction_journal_pair() FROM PUBLIC;
-- The table is intentionally not exposed to authenticated/anon; only a trusted
-- accounting service with a verified Owner approval may run the correction.
