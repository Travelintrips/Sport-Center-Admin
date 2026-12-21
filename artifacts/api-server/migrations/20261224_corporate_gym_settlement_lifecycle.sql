-- DEV candidate only. No live mutation, schedule, worker or device changes.
BEGIN;
-- A distinct accounting source prevents collision with invoice, payment or bank IDs.
DO $cg$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typname='accounting_entry_source' AND t.typtype='e') THEN
   ALTER TYPE public.accounting_entry_source ADD VALUE IF NOT EXISTS 'sport_center_corporate_withholding';
 END IF;
END $cg$;
-- Private bounded PDF evidence, not a public bucket.
CREATE TABLE sport_center.corporate_gym_withholding_documents(
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 finance_request_id integer NOT NULL UNIQUE REFERENCES sport_center.corporate_gym_invoice_bindings(finance_request_id) ON DELETE RESTRICT,
 tax_type text NOT NULL CHECK(tax_type IN ('pph22','pph23')),
 certificate_reference text NOT NULL CHECK(length(certificate_reference) BETWEEN 5 AND 100),
 certificate_date date NOT NULL, withheld_amount bigint NOT NULL CHECK(withheld_amount>0),
 document_sha256 text NOT NULL UNIQUE CHECK(document_sha256 ~ '^[0-9a-f]{64}$'),
 document_pdf bytea NOT NULL CHECK(octet_length(document_pdf) BETWEEN 20 AND 524288),
 uploaded_by integer NOT NULL REFERENCES sport_center.users(id), created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tax_type,certificate_reference)
);
CREATE TABLE sport_center.corporate_gym_withholding_reviews(
 document_id integer PRIMARY KEY REFERENCES sport_center.corporate_gym_withholding_documents(id) ON DELETE RESTRICT,
 review_revision text NOT NULL CHECK(review_revision ~ '^[0-9a-f]{64}$'),
 reviewed_by integer NOT NULL REFERENCES sport_center.users(id), reviewed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sport_center.corporate_gym_withholding_allocations(
 finance_request_id integer PRIMARY KEY REFERENCES sport_center.corporate_gym_invoice_bindings(finance_request_id) ON DELETE RESTRICT,
 document_id integer NOT NULL UNIQUE REFERENCES sport_center.corporate_gym_withholding_reviews(document_id) ON DELETE RESTRICT,
 amount bigint NOT NULL CHECK(amount>0),
 public_entry_id integer NOT NULL UNIQUE REFERENCES public.accounting_entries(id),
 local_journal_id integer NOT NULL UNIQUE REFERENCES sport_center.accounting_journals(id),
 allocated_by integer NOT NULL REFERENCES sport_center.users(id), created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE sport_center.corporate_gym_withholding_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_withholding_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_withholding_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sport_center.corporate_gym_withholding_documents,sport_center.corporate_gym_withholding_reviews,sport_center.corporate_gym_withholding_allocations FROM PUBLIC,anon,authenticated,sport_center_app;
GRANT SELECT,INSERT ON sport_center.corporate_gym_withholding_documents,sport_center.corporate_gym_withholding_reviews,sport_center.corporate_gym_withholding_allocations TO sport_center_app;
GRANT USAGE ON SEQUENCE sport_center.corporate_gym_withholding_documents_id_seq TO sport_center_app;
CREATE POLICY cg_wh_doc_read ON sport_center.corporate_gym_withholding_documents FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_wh_doc_insert ON sport_center.corporate_gym_withholding_documents FOR INSERT TO sport_center_app WITH CHECK(true);
CREATE POLICY cg_wh_review_read ON sport_center.corporate_gym_withholding_reviews FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_wh_review_insert ON sport_center.corporate_gym_withholding_reviews FOR INSERT TO sport_center_app WITH CHECK(true);
CREATE POLICY cg_wh_alloc_read ON sport_center.corporate_gym_withholding_allocations FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_wh_alloc_insert ON sport_center.corporate_gym_withholding_allocations FOR INSERT TO sport_center_app WITH CHECK(true);
CREATE POLICY cg_wh_ledger_read ON public.fleet_ledger_entries FOR SELECT TO sport_center_app USING(company_id=1 AND source_type='sport_center_corporate_withholding' AND EXISTS(
 SELECT 1 FROM sport_center.corporate_gym_withholding_reviews r WHERE r.document_id=fleet_ledger_entries.source_id));
CREATE POLICY cg_wh_ledger_insert ON public.fleet_ledger_entries FOR INSERT TO sport_center_app WITH CHECK(company_id=1 AND source_type='sport_center_corporate_withholding' AND EXISTS(
 SELECT 1 FROM sport_center.corporate_gym_withholding_reviews r WHERE r.document_id=fleet_ledger_entries.source_id));
CREATE TABLE sport_center.corporate_gym_settlements(
 finance_request_id integer NOT NULL REFERENCES sport_center.corporate_gym_invoice_bindings(finance_request_id) ON DELETE RESTRICT,
 mutation_id integer PRIMARY KEY REFERENCES public.bank_mutations(id) ON DELETE RESTRICT,
 mutation_key text NOT NULL UNIQUE,
 bank_date date NOT NULL,
 settled_amount bigint NOT NULL CHECK(settled_amount>0),
 public_entry_id integer NOT NULL UNIQUE REFERENCES public.accounting_entries(id) ON DELETE RESTRICT,
 local_journal_id integer NOT NULL UNIQUE REFERENCES sport_center.accounting_journals(id) ON DELETE RESTRICT,
 review_revision text NOT NULL CHECK(length(review_revision)=64),
 settled_by integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE sport_center.corporate_gym_settlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sport_center.corporate_gym_settlements FROM PUBLIC,anon,authenticated,sport_center_app;
GRANT SELECT,INSERT ON sport_center.corporate_gym_settlements TO sport_center_app;
CREATE POLICY cg_settlement_read ON sport_center.corporate_gym_settlements FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_settlement_insert ON sport_center.corporate_gym_settlements FOR INSERT TO sport_center_app WITH CHECK(true);
-- Every payment must match cumulative immutable cash allocations; no direct status edit.
CREATE OR REPLACE FUNCTION sport_center.guard_corporate_gym_invoice_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $$
DECLARE old_id integer; new_id integer; cash_total numeric;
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
 IF EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.invoice_id=old_id OR b.invoice_id=new_id) THEN
   IF TG_TABLE_NAME='company_invoices' AND TG_OP='UPDATE' THEN
     SELECT COALESCE(sum(s.settled_amount),0) INTO cash_total FROM sport_center.corporate_gym_settlements s
       JOIN sport_center.corporate_gym_invoice_bindings b USING(finance_request_id) WHERE b.invoice_id=OLD.id;
     IF OLD.invoice_status::text IN('unpaid','partial_paid') AND OLD.status=OLD.invoice_status::text
       AND OLD.net_amount+OLD.pph_amount=OLD.grand_total
       AND OLD.paid_amount+OLD.remaining_amount=OLD.net_amount
       AND cash_total>OLD.paid_amount AND cash_total<=OLD.net_amount
       AND NEW.paid_amount=cash_total AND NEW.remaining_amount=OLD.net_amount-cash_total
       AND ((NEW.remaining_amount>0 AND NEW.invoice_status::text='partial_paid' AND NEW.status='partial_paid')
         OR (NEW.remaining_amount=0 AND (OLD.pph_amount=0 OR EXISTS(SELECT 1 FROM sport_center.corporate_gym_withholding_allocations w JOIN sport_center.corporate_gym_invoice_bindings b USING(finance_request_id) WHERE b.invoice_id=OLD.id AND w.amount=OLD.pph_amount)) AND NEW.invoice_status::text='paid' AND NEW.status='paid'))
       AND (to_jsonb(NEW)-ARRAY['invoice_status','status','paid_amount','remaining_amount','updated_at']) =
           (to_jsonb(OLD)-ARRAY['invoice_status','status','paid_amount','remaining_amount','updated_at']) THEN
       RETURN NEW;
     END IF;
   END IF;
   RAISE EXCEPTION 'CG_INVOICE_IMMUTABLE_USE_OFFICIAL_FINANCE_ROUTE' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
-- Prevent post-settlement legacy mutation, unmatch/void, or rebinding.
-- A later controlled reversal route must append reversal evidence, not edit history.
CREATE FUNCTION sport_center.guard_corporate_gym_settlement_bank() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM sport_center.corporate_gym_settlements WHERE mutation_id=OLD.id) THEN
   RAISE EXCEPTION 'CG_SETTLED_MUTATION_LOCKED' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER cg_settlement_bank_guard BEFORE UPDATE OR DELETE ON public.bank_mutations
 FOR EACH ROW EXECUTE FUNCTION sport_center.guard_corporate_gym_settlement_bank();
CREATE FUNCTION sport_center.guard_corporate_gym_settlement_entry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $$
DECLARE entry integer;
BEGIN
 IF TG_TABLE_NAME='accounting_entries' THEN entry=OLD.id;
 ELSIF TG_OP='INSERT' THEN entry=NEW.entry_id;
 ELSE entry=OLD.entry_id; END IF;
 IF EXISTS(SELECT 1 FROM sport_center.corporate_gym_settlements WHERE public_entry_id=entry UNION ALL SELECT 1 FROM sport_center.corporate_gym_withholding_allocations WHERE public_entry_id=entry) THEN
   RAISE EXCEPTION 'CG_SETTLEMENT_JOURNAL_LOCKED' USING ERRCODE='23514';
 END IF;
 IF TG_TABLE_NAME='accounting_entry_lines' AND TG_OP='UPDATE' THEN
   IF EXISTS(SELECT 1 FROM sport_center.corporate_gym_settlements WHERE public_entry_id=NEW.entry_id UNION ALL SELECT 1 FROM sport_center.corporate_gym_withholding_allocations WHERE public_entry_id=NEW.entry_id) THEN
     RAISE EXCEPTION 'CG_SETTLEMENT_JOURNAL_LOCKED' USING ERRCODE='23514';
   END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER cg_settlement_entry_guard BEFORE UPDATE OR DELETE ON public.accounting_entries
 FOR EACH ROW EXECUTE FUNCTION sport_center.guard_corporate_gym_settlement_entry();
CREATE TRIGGER cg_settlement_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON public.accounting_entry_lines
 FOR EACH ROW EXECUTE FUNCTION sport_center.guard_corporate_gym_settlement_entry();
-- A transaction must establish the posted, reconciled source and invoice status,
-- not merely insert a receipt with arbitrary references.
CREATE FUNCTION sport_center.check_corporate_gym_settlement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b
   JOIN sport_center.company_invoices i ON i.id=b.invoice_id
   JOIN public.bank_mutations m ON m.id=NEW.mutation_id
   JOIN public.accounting_entries e ON e.id=NEW.public_entry_id
   WHERE b.finance_request_id=NEW.finance_request_id
    AND i.status=i.invoice_status::text
    AND i.paid_amount=(SELECT sum(s.settled_amount) FROM sport_center.corporate_gym_settlements s WHERE s.finance_request_id=b.finance_request_id)
    AND i.paid_amount+i.remaining_amount=i.net_amount
    AND ((i.invoice_status::text='partial_paid' AND i.remaining_amount>0) OR (i.invoice_status::text='paid' AND i.remaining_amount=0 AND (i.pph_amount=0 OR EXISTS(SELECT 1 FROM sport_center.corporate_gym_withholding_allocations w WHERE w.finance_request_id=b.finance_request_id AND w.amount=i.pph_amount))))
    AND m.status='posted' AND m.journal_entry_id=e.id AND m.accounting_posted
    AND m.linked_transaction_type='sport_center_invoice' AND m.linked_transaction_id=i.id
    AND m.mutation_key=NEW.mutation_key AND m.transaction_date::text=NEW.bank_date::text AND m.amount=NEW.settled_amount
    AND e.status::text='posted' AND e.source::text='bank_reconciliation' AND e.source_id=m.id
    AND e.total_debit=NEW.settled_amount AND e.total_credit=NEW.settled_amount) THEN
   RAISE EXCEPTION 'CG_SETTLEMENT_EVIDENCE_REQUIRED' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER cg_settlement_complete AFTER INSERT ON sport_center.corporate_gym_settlements
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sport_center.check_corporate_gym_settlement();
REVOKE ALL ON FUNCTION sport_center.guard_corporate_gym_settlement_bank(),sport_center.guard_corporate_gym_settlement_entry(),sport_center.check_corporate_gym_settlement() FROM PUBLIC,anon,authenticated;
CREATE FUNCTION sport_center.check_cg_withholding_allocation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM sport_center.corporate_gym_withholding_documents d
 JOIN sport_center.corporate_gym_withholding_reviews r ON r.document_id=d.id
 JOIN sport_center.corporate_gym_invoice_bindings b ON b.finance_request_id=d.finance_request_id
 JOIN sport_center.company_invoices i ON i.id=b.invoice_id
 JOIN public.accounting_entries e ON e.id=NEW.public_entry_id
 WHERE d.id=NEW.document_id AND d.finance_request_id=NEW.finance_request_id
 AND d.withheld_amount=NEW.amount AND i.pph_amount=NEW.amount AND i.invoice_status::text='paid' AND i.status='paid' AND i.remaining_amount=0
 AND e.company_id=1 AND e.source::text='sport_center_corporate_withholding' AND e.source_id=d.id AND e.status::text='posted'
 AND e.total_debit=NEW.amount AND e.total_credit=NEW.amount
 AND EXISTS(SELECT 1 FROM public.accounting_entry_lines l JOIN public.chart_of_accounts c ON c.id=l.account_id
 WHERE l.entry_id=e.id AND c.code=CASE d.tax_type WHEN 'pph22' THEN '1-1074-CST' WHEN 'pph23' THEN '1-1075-CST' END AND l.debit=NEW.amount AND l.credit=0)
 AND EXISTS(SELECT 1 FROM public.accounting_entry_lines l JOIN public.chart_of_accounts c ON c.id=l.account_id
 WHERE l.entry_id=e.id AND c.code='1-1030-CST' AND l.credit=NEW.amount AND l.debit=0))
 THEN RAISE EXCEPTION 'CG_WITHHOLDING_EVIDENCE_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $cg$;
REVOKE ALL ON FUNCTION sport_center.check_cg_withholding_allocation() FROM PUBLIC,anon,authenticated;
CREATE CONSTRAINT TRIGGER cg_wh_allocation_complete AFTER INSERT ON sport_center.corporate_gym_withholding_allocations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sport_center.check_cg_withholding_allocation();
-- Corporate employees are separate from ordinary paid membership. Registration
-- explicitly links a pre-existing verified membership mapping; no fake payment.
CREATE TABLE sport_center.corporate_gym_device_assignments(
 roster_id integer PRIMARY KEY REFERENCES sport_center.corporate_gym_roster_drafts(id) ON DELETE RESTRICT,
 membership_id integer NOT NULL UNIQUE REFERENCES sport_center.sport_memberships(id) ON DELETE RESTRICT,
 device_serial text NOT NULL CHECK(device_serial='TDBD234200545'), user_pin text NOT NULL CHECK(user_pin ~ '^[0-9]{1,8}$'),
 device_uid integer NOT NULL CHECK(device_uid BETWEEN 1 AND 65534), device_name text NOT NULL,
 registered_by integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(device_serial,user_pin)
);
-- Commands are references to the existing durable X904 queue. ACK and snapshot
-- remain authoritative; intent never overwrites a machine state.
CREATE TABLE sport_center.corporate_gym_access_actions(
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 roster_id integer NOT NULL REFERENCES sport_center.corporate_gym_device_assignments(roster_id) ON DELETE RESTRICT,
 command_id uuid NOT NULL UNIQUE REFERENCES sport_center.x904_user_commands(command_id) ON DELETE RESTRICT,
 action_key text NOT NULL UNIQUE,
 target_group integer NOT NULL CHECK(target_group IN(1,2)),
 replacement_id integer REFERENCES sport_center.corporate_gym_replacement_requests(id) ON DELETE RESTRICT,
 actor_id integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sport_center.corporate_gym_replacement_completions(
 replacement_id integer PRIMARY KEY REFERENCES sport_center.corporate_gym_replacement_requests(id) ON DELETE RESTRICT,
 old_roster_id integer NOT NULL UNIQUE REFERENCES sport_center.corporate_gym_roster_drafts(id) ON DELETE RESTRICT,
 new_roster_id integer NOT NULL UNIQUE REFERENCES sport_center.corporate_gym_roster_drafts(id) ON DELETE RESTRICT,
 suspension_action_id integer NOT NULL UNIQUE REFERENCES sport_center.corporate_gym_access_actions(id) ON DELETE RESTRICT,
 prior_revision text NOT NULL CHECK(length(prior_revision)=64),
 next_revision text NOT NULL CHECK(length(next_revision)=64),
 completed_by integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE sport_center.corporate_gym_device_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_access_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_replacement_completions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sport_center.corporate_gym_device_assignments,sport_center.corporate_gym_access_actions,sport_center.corporate_gym_replacement_completions FROM PUBLIC,anon,authenticated,sport_center_app;
GRANT SELECT,INSERT ON sport_center.corporate_gym_device_assignments,sport_center.corporate_gym_access_actions,sport_center.corporate_gym_replacement_completions TO sport_center_app;
GRANT USAGE ON SEQUENCE sport_center.corporate_gym_access_actions_id_seq TO sport_center_app;
CREATE POLICY cg_device_read ON sport_center.corporate_gym_device_assignments FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_device_insert ON sport_center.corporate_gym_device_assignments FOR INSERT TO sport_center_app WITH CHECK(true);
CREATE POLICY cg_access_read ON sport_center.corporate_gym_access_actions FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_access_insert ON sport_center.corporate_gym_access_actions FOR INSERT TO sport_center_app WITH CHECK(true);
CREATE POLICY cg_replace_read ON sport_center.corporate_gym_replacement_completions FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_replace_insert ON sport_center.corporate_gym_replacement_completions FOR INSERT TO sport_center_app WITH CHECK(true);
-- Scope existing projection policies to settlement entries with the canonical
-- source-qualified reconciliation match (not generic bank access grants).
CREATE POLICY cg_settlement_ledger_read ON public.fleet_ledger_entries FOR SELECT TO sport_center_app
 USING(company_id=1 AND source_type='bank_reconciliation' AND EXISTS(
  SELECT 1 FROM public.bank_reconciliation_matches m JOIN sport_center.corporate_gym_invoice_bindings b ON b.invoice_id::text=m.candidate_id::text
  WHERE m.mutation_id=fleet_ledger_entries.source_id AND m.candidate_type='invoice' AND m.candidate_source='sport_center.company_invoices' AND m.status='approved'));
CREATE POLICY cg_settlement_ledger_insert ON public.fleet_ledger_entries FOR INSERT TO sport_center_app
 WITH CHECK(company_id=1 AND source_type='bank_reconciliation' AND EXISTS(
  SELECT 1 FROM public.bank_reconciliation_matches m JOIN sport_center.corporate_gym_invoice_bindings b ON b.invoice_id::text=m.candidate_id::text
  WHERE m.mutation_id=fleet_ledger_entries.source_id AND m.candidate_type='invoice' AND m.candidate_source='sport_center.company_invoices' AND m.status='approved'));
COMMIT;
