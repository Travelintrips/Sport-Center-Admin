-- DEV candidate. Dedicated NOLOGIN role; no inherited shared finance grants.
BEGIN;
CREATE ROLE sc_cg_finance_dev_v1 NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
-- Select an observed, explicitly approved existing DEV runtime login, never
-- grant the finance bridge to the entire sport_center_app NOLOGIN group.
CREATE TABLE sport_center.cg_finance_runtime_actor_dev(
 role_name name PRIMARY KEY, registered_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE sport_center.cg_finance_runtime_actor_dev ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sport_center.cg_finance_runtime_actor_dev FROM PUBLIC,anon,authenticated,sport_center_app,sc_cg_finance_dev_v1;
DO $cg$
DECLARE actor name:=NULLIF(current_setting('sport_center.cg_dev_runtime_actor',true),'')::name;
BEGIN
 IF actor IS NULL OR NOT EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=actor AND r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND pg_has_role(r.oid,'sport_center_app','USAGE'))
 THEN RAISE EXCEPTION 'CG_VERIFIED_DEV_RUNTIME_LOGIN_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=actor AND pg_has_role(r.oid,'sc_cg_finance_dev_v1','USAGE'))
 THEN RAISE EXCEPTION 'CG_FINANCE_ROLE_INHERITANCE_FORBIDDEN'; END IF;
 EXECUTE format('GRANT sc_cg_finance_dev_v1 TO %I WITH INHERIT FALSE, SET TRUE, ADMIN FALSE',actor);
 INSERT INTO sport_center.cg_finance_runtime_actor_dev(role_name) VALUES(actor);
END $cg$;
CREATE FUNCTION sport_center.cg_finance_runtime_allowed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
 SELECT EXISTS(SELECT 1 FROM sport_center.cg_finance_runtime_actor_dev a JOIN pg_roles r ON r.rolname=a.role_name
 WHERE a.role_name=session_user AND r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole
 AND pg_has_role(r.oid,'sport_center_app','USAGE') AND pg_has_role(r.oid,'sc_cg_finance_dev_v1','SET')
 AND NOT pg_has_role(r.oid,'sc_cg_finance_dev_v1','USAGE'))
$cg$;
REVOKE ALL ON FUNCTION sport_center.cg_finance_runtime_allowed() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION sport_center.cg_finance_runtime_allowed() TO sport_center_app,sc_cg_finance_dev_v1;
GRANT USAGE ON SCHEMA public,sport_center TO sc_cg_finance_dev_v1;
-- Do not activate dormant refund policies for the application role.
-- Migration aborts for any unexpected broad application grants.
DO $cg$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['financial_periods','accounting_period_locks','financial_closings','accounting_journals','chart_of_accounts','accounting_settings','company_bank_accounts','bank_mutations','bank_mutation_imports','bank_reconciliation_matches','bank_sheet_configs','accounting_entries','accounting_entry_lines','fleet_ledger_entries','gl_tax_lines','bank_reconciliation_audit'] LOOP
   IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||t) AND relrowsecurity) THEN
     RAISE EXCEPTION 'CG_FINANCE_RLS_REQUIRED: %',t;
   END IF;
   IF (has_table_privilege('sport_center_app','public.'||t,'SELECT,INSERT,UPDATE,DELETE') OR EXISTS(SELECT 1 FROM sport_center.cg_finance_runtime_actor_dev a WHERE has_table_privilege(a.role_name,'public.'||t,'SELECT,INSERT,UPDATE,DELETE'))) THEN
     RAISE EXCEPTION 'CG_UNEXPECTED_DIRECT_FINANCE_GRANT: %',t;
   END IF;
 END LOOP;
END $cg$;
-- Read-only evidence tables. No grant on raw statement files, sheet credentials,
-- withholding PDF contents, other companies or the worker/command queue.
GRANT SELECT ON sport_center.corporate_gym_invoice_bindings,sport_center.corporate_gym_invoice_postings,
 sport_center.corporate_gym_settlements,sport_center.corporate_gym_withholding_reviews,
 sport_center.corporate_gym_withholding_allocations TO sc_cg_finance_dev_v1;
GRANT SELECT(mutation_key,status) ON sport_center.bank_mutations TO sc_cg_finance_dev_v1;
GRANT SELECT(is_locked,period_start,period_end) ON sport_center.accounting_period_locks TO sc_cg_finance_dev_v1;
CREATE POLICY cg_finance_evidence_invoice_bindings ON sport_center.corporate_gym_invoice_bindings FOR SELECT TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed());
CREATE POLICY cg_finance_evidence_invoice_postings ON sport_center.corporate_gym_invoice_postings FOR SELECT TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed());
CREATE POLICY cg_finance_evidence_settlements ON sport_center.corporate_gym_settlements FOR SELECT TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed());
CREATE POLICY cg_finance_evidence_withholding_reviews ON sport_center.corporate_gym_withholding_reviews FOR SELECT TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed());
CREATE POLICY cg_finance_evidence_withholding_allocations ON sport_center.corporate_gym_withholding_allocations FOR SELECT TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed());
CREATE POLICY cg_finance_evidence_bank_mutations ON sport_center.bank_mutations FOR SELECT TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed());
CREATE POLICY cg_finance_evidence_accounting_period_locks ON sport_center.accounting_period_locks FOR SELECT TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed());
GRANT SELECT ON public.financial_periods,public.accounting_period_locks,public.financial_closings,public.accounting_journals,public.chart_of_accounts,
 public.accounting_entries,public.accounting_entry_lines,public.fleet_ledger_entries,public.gl_tax_lines,public.bank_mutation_imports,public.bank_reconciliation_matches,public.bank_reconciliation_audit TO sc_cg_finance_dev_v1;
GRANT SELECT(company_id,bank_journal_id) ON public.accounting_settings TO sc_cg_finance_dev_v1;
GRANT SELECT(id,company_id,coa_id,is_active) ON public.company_bank_accounts TO sc_cg_finance_dev_v1;
GRANT SELECT(id,company_id,bank_account_id,tab_name,is_active,last_sync_status,last_synced_at) ON public.bank_sheet_configs TO sc_cg_finance_dev_v1;
GRANT SELECT(id,company_id,bank_account_id,transaction_date,description,mutation_key,amount,credit_amount,debit_amount,direction,status,source,
 import_batch_id,import_row_id,journal_entry_id,accounting_posted,linked_transaction_type,linked_transaction_id,suspected_duplicate,canonical_key,
 matched_payment_id,matched_order_id,sheet_config_id,source_classification,reconciliation_status,updated_at) ON public.bank_mutations TO sc_cg_finance_dev_v1;
-- Table UPDATE privilege is required for NOWAIT locks. Only explicit UPDATE
-- policies below can change rows, and trigger guards restrict changed fields.
GRANT UPDATE ON public.financial_periods,public.accounting_period_locks,public.financial_closings,public.bank_sheet_configs,
 public.bank_reconciliation_matches,public.accounting_entries,public.bank_mutations,public.bank_mutation_imports TO sc_cg_finance_dev_v1;
GRANT INSERT ON public.accounting_entries,public.accounting_entry_lines,public.fleet_ledger_entries,public.gl_tax_lines,
 public.bank_reconciliation_matches,public.bank_reconciliation_audit TO sc_cg_finance_dev_v1;
DO $cg$
DECLARE t text; seq text;
BEGIN
 FOREACH t IN ARRAY ARRAY['accounting_entries','accounting_entry_lines','fleet_ledger_entries','gl_tax_lines','bank_reconciliation_matches','bank_reconciliation_audit'] LOOP
  seq:=pg_get_serial_sequence('public.'||t,'id');
  IF seq IS NULL THEN RAISE EXCEPTION 'CG_FINANCE_SEQUENCE_MISSING: %',t; END IF;
  EXECUTE format('GRANT USAGE ON SEQUENCE %s TO sc_cg_finance_dev_v1',seq);
 END LOOP;
END $cg$;
CREATE POLICY cg_finance_scope ON public.financial_periods AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1)) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1));
CREATE POLICY cg_finance_read ON public.financial_periods FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.accounting_period_locks AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id IN(0,1))) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id IN(0,1)));
CREATE POLICY cg_finance_read ON public.accounting_period_locks FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.financial_closings AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1)) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1));
CREATE POLICY cg_finance_read ON public.financial_closings FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.accounting_journals AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1)) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1));
CREATE POLICY cg_finance_read ON public.accounting_journals FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.chart_of_accounts AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1)) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1));
CREATE POLICY cg_finance_read ON public.chart_of_accounts FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.accounting_settings AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1)) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1));
CREATE POLICY cg_finance_read ON public.accounting_settings FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.company_bank_accounts AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1)) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1));
CREATE POLICY cg_finance_read ON public.company_bank_accounts FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.bank_mutations AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1)) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1));
CREATE POLICY cg_finance_read ON public.bank_mutations FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.bank_mutation_imports AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1 AND EXISTS(SELECT 1 FROM public.bank_mutations m WHERE m.import_row_id=bank_mutation_imports.id AND m.import_batch_id=bank_mutation_imports.import_batch_id AND m.company_id=1))) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1 AND EXISTS(SELECT 1 FROM public.bank_mutations m WHERE m.import_row_id=bank_mutation_imports.id AND m.import_batch_id=bank_mutation_imports.import_batch_id AND m.company_id=1)));
CREATE POLICY cg_finance_read ON public.bank_mutation_imports FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.bank_reconciliation_matches AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (EXISTS(SELECT 1 FROM public.bank_mutations m WHERE m.id=bank_reconciliation_matches.mutation_id AND m.company_id=1))) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (EXISTS(SELECT 1 FROM public.bank_mutations m WHERE m.id=bank_reconciliation_matches.mutation_id AND m.company_id=1)));
CREATE POLICY cg_finance_read ON public.bank_reconciliation_matches FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.bank_sheet_configs AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1 AND lower(btrim(tab_name))='mutasidev')) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1 AND lower(btrim(tab_name))='mutasidev'));
CREATE POLICY cg_finance_read ON public.bank_sheet_configs FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.accounting_entries AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1 AND source::text IN ('sport_center_invoice','bank_reconciliation','sport_center_corporate_withholding'))) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1 AND source::text IN ('sport_center_invoice','bank_reconciliation','sport_center_corporate_withholding')));
CREATE POLICY cg_finance_read ON public.accounting_entries FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.accounting_entry_lines AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1 AND EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id=accounting_entry_lines.entry_id AND e.source_module='corporate_gym'))) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1 AND EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id=accounting_entry_lines.entry_id AND e.source_module='corporate_gym')));
CREATE POLICY cg_finance_read ON public.accounting_entry_lines FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.fleet_ledger_entries AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1 AND EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.company_id=1 AND e.source_module='corporate_gym' AND e.source::text=fleet_ledger_entries.source_type AND e.source_id=fleet_ledger_entries.source_id AND e.entry_number=fleet_ledger_entries.source_ref))) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1 AND EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.company_id=1 AND e.source_module='corporate_gym' AND e.source::text=fleet_ledger_entries.source_type AND e.source_id=fleet_ledger_entries.source_id AND e.entry_number=fleet_ledger_entries.source_ref)));
CREATE POLICY cg_finance_read ON public.fleet_ledger_entries FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.gl_tax_lines AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (company_id=1 AND EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id=gl_tax_lines.accounting_entry_id AND e.source_module='corporate_gym' AND e.source::text='sport_center_invoice'))) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (company_id=1 AND EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id=gl_tax_lines.accounting_entry_id AND e.source_module='corporate_gym' AND e.source::text='sport_center_invoice')));
CREATE POLICY cg_finance_read ON public.gl_tax_lines FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_scope ON public.bank_reconciliation_audit AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed() AND (EXISTS(SELECT 1 FROM public.bank_mutations m WHERE m.id=bank_reconciliation_audit.mutation_id AND m.company_id=1))) WITH CHECK(sport_center.cg_finance_runtime_allowed() AND (EXISTS(SELECT 1 FROM public.bank_mutations m WHERE m.id=bank_reconciliation_audit.mutation_id AND m.company_id=1)));
CREATE POLICY cg_finance_read ON public.bank_reconciliation_audit FOR SELECT TO sc_cg_finance_dev_v1 USING(true);
CREATE POLICY cg_finance_write ON public.accounting_entries FOR INSERT TO sc_cg_finance_dev_v1 WITH CHECK(source_module='corporate_gym' AND company_id=1 AND ((source::text='sport_center_invoice' AND source_schema='sport_center' AND source_table='company_invoices' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.invoice_id=accounting_entries.source_id)) OR (source::text='bank_reconciliation' AND source_schema='public' AND source_table='bank_mutations' AND EXISTS(SELECT 1 FROM public.bank_reconciliation_matches m WHERE m.mutation_id=accounting_entries.source_id AND m.status='approved' AND m.candidate_source='sport_center.company_invoices' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.invoice_id::text=m.candidate_id))) OR (source::text='sport_center_corporate_withholding' AND source_schema='sport_center' AND source_table='corporate_gym_withholding_documents' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_withholding_reviews w WHERE w.document_id=accounting_entries.source_id))) AND status::text='draft' AND entry_status='DRAFT' AND total_debit=total_credit AND total_debit>0);
CREATE POLICY cg_finance_post ON public.accounting_entries FOR UPDATE TO sc_cg_finance_dev_v1 USING(source_module='corporate_gym' AND company_id=1 AND ((source::text='sport_center_invoice' AND source_schema='sport_center' AND source_table='company_invoices' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.invoice_id=accounting_entries.source_id)) OR (source::text='bank_reconciliation' AND source_schema='public' AND source_table='bank_mutations' AND EXISTS(SELECT 1 FROM public.bank_reconciliation_matches m WHERE m.mutation_id=accounting_entries.source_id AND m.status='approved' AND m.candidate_source='sport_center.company_invoices' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.invoice_id::text=m.candidate_id))) OR (source::text='sport_center_corporate_withholding' AND source_schema='sport_center' AND source_table='corporate_gym_withholding_documents' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_withholding_reviews w WHERE w.document_id=accounting_entries.source_id))) AND status::text='draft') WITH CHECK(source_module='corporate_gym' AND company_id=1 AND ((source::text='sport_center_invoice' AND source_schema='sport_center' AND source_table='company_invoices' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.invoice_id=accounting_entries.source_id)) OR (source::text='bank_reconciliation' AND source_schema='public' AND source_table='bank_mutations' AND EXISTS(SELECT 1 FROM public.bank_reconciliation_matches m WHERE m.mutation_id=accounting_entries.source_id AND m.status='approved' AND m.candidate_source='sport_center.company_invoices' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.invoice_id::text=m.candidate_id))) OR (source::text='sport_center_corporate_withholding' AND source_schema='sport_center' AND source_table='corporate_gym_withholding_documents' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_withholding_reviews w WHERE w.document_id=accounting_entries.source_id))) AND status::text='posted' AND entry_status='POSTED');
CREATE POLICY cg_finance_write ON public.accounting_entry_lines FOR INSERT TO sc_cg_finance_dev_v1 WITH CHECK(source_module='corporate_gym' AND company_id=1 AND EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id=entry_id AND e.source_module='corporate_gym' AND e.status::text='draft' AND e.source_id=accounting_entry_lines.source_id AND e.source_table=accounting_entry_lines.source_table));
CREATE POLICY cg_finance_write ON public.fleet_ledger_entries FOR INSERT TO sc_cg_finance_dev_v1 WITH CHECK(EXISTS(SELECT 1 FROM public.accounting_entries e JOIN public.accounting_entry_lines l ON l.entry_id=e.id WHERE e.source_module='corporate_gym' AND e.status::text='draft' AND e.entry_number=fleet_ledger_entries.source_ref AND l.account_id=fleet_ledger_entries.account_id AND l.debit=fleet_ledger_entries.debit AND l.credit=fleet_ledger_entries.credit));
CREATE POLICY cg_finance_write ON public.gl_tax_lines FOR INSERT TO sc_cg_finance_dev_v1 WITH CHECK(entity_type='company_invoice' AND tax_type='PPN_OUT' AND direction='out' AND NOT is_reported);
CREATE POLICY cg_finance_write ON public.bank_reconciliation_matches FOR INSERT TO sc_cg_finance_dev_v1 WITH CHECK(candidate_type='invoice' AND candidate_source='sport_center.company_invoices' AND status='approved' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.invoice_id::text=bank_reconciliation_matches.candidate_id) AND EXISTS(SELECT 1 FROM public.bank_mutations m WHERE m.id=mutation_id AND m.company_id=1 AND m.direction='IN' AND m.status='unmatched' AND m.source IN('bank_import','google_sheet') AND m.canonical_key IS NOT NULL AND NOT m.suspected_duplicate AND NOT m.accounting_posted AND m.journal_entry_id IS NULL));
CREATE POLICY cg_finance_post ON public.bank_mutations FOR UPDATE TO sc_cg_finance_dev_v1 USING(direction='IN' AND status='unmatched' AND source IN('bank_import','google_sheet') AND canonical_key IS NOT NULL AND NOT suspected_duplicate AND NOT accounting_posted AND journal_entry_id IS NULL)
 WITH CHECK(status='posted' AND accounting_posted AND linked_transaction_type='sport_center_invoice' AND reconciliation_status='reconciled'
 AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.invoice_id=bank_mutations.linked_transaction_id)
 AND EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id=bank_mutations.journal_entry_id AND e.source::text='bank_reconciliation' AND e.source_module='corporate_gym' AND e.source_id=bank_mutations.id AND e.status::text='posted'));
CREATE POLICY cg_finance_post ON public.bank_mutation_imports FOR UPDATE TO sc_cg_finance_dev_v1 USING(journal_entry_id IS NULL AND status NOT IN('REJECTED','DUPLICATE','POSTED'))
 WITH CHECK(reconciliation_status='RECONCILED' AND linked_transaction_type='sport_center_invoice' AND EXISTS(SELECT 1 FROM public.bank_mutations m WHERE m.import_row_id=bank_mutation_imports.id AND m.import_batch_id=bank_mutation_imports.import_batch_id AND m.journal_entry_id=bank_mutation_imports.journal_entry_id AND m.linked_transaction_id=bank_mutation_imports.linked_transaction_id AND m.status='posted' AND m.accounting_posted));
CREATE POLICY cg_finance_write ON public.bank_reconciliation_audit FOR INSERT TO sc_cg_finance_dev_v1 WITH CHECK(action='CANONICAL_POSTED' AND meta->>'source_module'='corporate_gym' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_settlements s WHERE s.mutation_id=bank_reconciliation_audit.mutation_id AND s.public_entry_id::text=meta->>'journal_entry_id'));
-- Bridge UPDATE grants permit locks but not changes to identity/amount/dates.
CREATE FUNCTION sport_center.cg_finance_update_fields() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,sport_center AS $cg$
DECLARE allowed text[];
BEGIN
 IF current_user<>'sc_cg_finance_dev_v1' THEN RETURN NEW; END IF;
 allowed:=CASE TG_TABLE_NAME
 WHEN 'accounting_entries' THEN ARRAY['status','entry_status','posted_at']
 WHEN 'bank_mutations' THEN ARRAY['status','accounting_posted','journal_entry_id','linked_transaction_type','linked_transaction_id','reconciliation_status','approved_by','approved_at','posted_by','posted_at','updated_at']
 WHEN 'bank_mutation_imports' THEN ARRAY['journal_entry_id','reconciliation_status','linked_transaction_type','linked_transaction_id']
 ELSE ARRAY[]::text[] END;
 IF (to_jsonb(NEW)-allowed) IS DISTINCT FROM (to_jsonb(OLD)-allowed) THEN RAISE EXCEPTION 'CG_FINANCE_METADATA_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $cg$;
REVOKE ALL ON FUNCTION sport_center.cg_finance_update_fields() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER cg_finance_field_guard BEFORE UPDATE ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION sport_center.cg_finance_update_fields();
CREATE TRIGGER cg_finance_field_guard BEFORE UPDATE ON public.bank_mutations FOR EACH ROW EXECUTE FUNCTION sport_center.cg_finance_update_fields();
CREATE TRIGGER cg_finance_field_guard BEFORE UPDATE ON public.bank_mutation_imports FOR EACH ROW EXECUTE FUNCTION sport_center.cg_finance_update_fields();
-- This read-only guard is intentionally a bounded integrity check, not a
-- privileged write bridge. It detects duplicates hidden by tenant RLS.
CREATE FUNCTION sport_center.cg_bank_identity_conflict(p_id integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
 SELECT CASE WHEN NOT sport_center.cg_finance_runtime_allowed() THEN true ELSE COALESCE((SELECT
 EXISTS(SELECT 1 FROM public.bank_mutations other WHERE other.id<>m.id AND other.status<>'rejected' AND (other.canonical_key=m.canonical_key OR other.mutation_key=m.mutation_key OR (m.import_row_id IS NOT NULL AND other.import_row_id=m.import_row_id AND other.import_batch_id=m.import_batch_id)))
 OR EXISTS(SELECT 1 FROM public.bank_reconciliation_matches r WHERE r.mutation_id=m.id AND r.status IN('approved','posted','reconciled'))
 OR EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.source::text='bank_reconciliation' AND e.source_id=m.id)
 OR EXISTS(SELECT 1 FROM sport_center.bank_mutations s WHERE s.mutation_key=m.mutation_key AND s.status::text<>'rejected')
 OR EXISTS(SELECT 1 FROM sport_center.corporate_gym_settlements s WHERE s.mutation_id=m.id OR s.mutation_key=m.mutation_key)
 FROM public.bank_mutations m WHERE m.id=p_id AND m.company_id=1 AND m.direction='IN'),true) END
$cg$;
REVOKE ALL ON FUNCTION sport_center.cg_bank_identity_conflict(integer) FROM PUBLIC,anon,authenticated,sport_center_app;
GRANT EXECUTE ON FUNCTION sport_center.cg_bank_identity_conflict(integer) TO sc_cg_finance_dev_v1;

-- No direct finance-only transaction may commit a Corporate GYM journal or
-- approved match without the corresponding immutable Sport Center receipt.
CREATE FUNCTION sport_center.cg_finance_receipt_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
BEGIN
 IF TG_TABLE_NAME='accounting_entries' THEN
  IF NEW.source_module IS DISTINCT FROM 'corporate_gym' THEN RETURN NEW; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id=NEW.id AND e.status::text='posted'
   AND ((e.source::text='sport_center_invoice' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_postings p WHERE p.public_entry_id=e.id))
    OR (e.source::text='bank_reconciliation' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_settlements s WHERE s.public_entry_id=e.id))
    OR (e.source::text='sport_center_corporate_withholding' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_withholding_allocations w WHERE w.public_entry_id=e.id)))) THEN
     RAISE EXCEPTION 'CG_FINANCE_RECEIPT_REQUIRED' USING ERRCODE='23514';
  END IF;
 ELSIF TG_TABLE_NAME='bank_reconciliation_matches' THEN
  IF NEW.candidate_source='sport_center.company_invoices' AND NEW.status='approved' AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b WHERE b.invoice_id::text=NEW.candidate_id)
   AND NOT EXISTS(SELECT 1 FROM sport_center.corporate_gym_settlements s JOIN sport_center.corporate_gym_invoice_bindings b USING(finance_request_id) WHERE s.mutation_id=NEW.mutation_id AND b.invoice_id::text=NEW.candidate_id) THEN
    RAISE EXCEPTION 'CG_FINANCE_MATCH_RECEIPT_REQUIRED' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $cg$;
REVOKE ALL ON FUNCTION sport_center.cg_finance_receipt_guard() FROM PUBLIC,anon,authenticated;
CREATE CONSTRAINT TRIGGER cg_finance_entry_receipt AFTER INSERT OR UPDATE ON public.accounting_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sport_center.cg_finance_receipt_guard();
CREATE CONSTRAINT TRIGGER cg_finance_match_receipt AFTER INSERT ON public.bank_reconciliation_matches DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sport_center.cg_finance_receipt_guard();
-- Source snapshot is immutable; no reconstruction of legacy bank identities.
ALTER TABLE sport_center.corporate_gym_settlements ADD COLUMN bank_source text NOT NULL,
 ADD COLUMN canonical_key text NOT NULL CHECK(length(btrim(canonical_key))>0),
 ADD COLUMN import_batch_id integer, ADD COLUMN import_row_id integer, ADD COLUMN sheet_config_id integer,
 ADD CONSTRAINT cg_bank_provenance_shape CHECK(
 (bank_source='bank_import' AND import_batch_id IS NOT NULL AND import_row_id IS NOT NULL AND sheet_config_id IS NULL) OR
 (bank_source='google_sheet' AND import_batch_id IS NULL AND import_row_id IS NULL AND sheet_config_id IS NOT NULL));
CREATE FUNCTION sport_center.cg_finance_settlement_provenance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.bank_mutations m WHERE m.id=NEW.mutation_id AND m.company_id=1
  AND m.source=NEW.bank_source AND m.canonical_key=NEW.canonical_key AND m.mutation_key=NEW.mutation_key
  AND m.direction='IN' AND NOT m.suspected_duplicate AND m.credit_amount=NEW.settled_amount AND m.debit_amount=0
  AND m.amount=NEW.settled_amount AND m.transaction_date=NEW.bank_date::text
  AND ((NEW.bank_source='bank_import' AND m.import_batch_id=NEW.import_batch_id AND m.import_row_id=NEW.import_row_id AND m.sheet_config_id IS NULL
   AND EXISTS(SELECT 1 FROM public.bank_mutation_imports r WHERE r.id=NEW.import_row_id AND r.import_batch_id=NEW.import_batch_id AND r.unique_key=NEW.mutation_key AND r.company_id=1 AND (r.bank_account_id IS NULL OR r.bank_account_id::text=m.bank_account_id)
     AND r.transaction_date=NEW.bank_date AND r.credit=NEW.settled_amount AND COALESCE(r.debit,0)=0 AND r.journal_entry_id=NEW.public_entry_id AND r.reconciliation_status='RECONCILED'))
   OR (NEW.bank_source='google_sheet' AND m.source_classification='actual_bank_mutation' AND m.sheet_config_id=NEW.sheet_config_id AND m.import_batch_id IS NULL AND m.import_row_id IS NULL
   AND m.canonical_key=encode(sha256(convert_to(concat_ws('|','1',m.bank_account_id,m.transaction_date,'0',(m.credit_amount*100)::bigint::text,btrim(regexp_replace(regexp_replace(upper(COALESCE(m.description,'')),'[[:space:]]+',' ','g'),'[^A-Z0-9 ]','','g'))),'UTF8')),'hex')
   AND EXISTS(SELECT 1 FROM public.bank_sheet_configs c WHERE c.id=NEW.sheet_config_id AND c.company_id=1 AND c.bank_account_id::text=m.bank_account_id AND c.is_active AND lower(btrim(c.tab_name))='mutasidev' AND c.last_sync_status='ok' AND c.last_synced_at IS NOT NULL))))
  OR NOT EXISTS(SELECT 1 FROM public.bank_reconciliation_audit a WHERE a.mutation_id=NEW.mutation_id AND a.action='CANONICAL_POSTED' AND a.meta->>'source_module'='corporate_gym' AND a.meta->>'journal_entry_id'=NEW.public_entry_id::text AND a.meta->>'canonical_key'=NEW.canonical_key)
 THEN RAISE EXCEPTION 'CG_FINANCE_CANONICAL_PROVENANCE_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $cg$;
REVOKE ALL ON FUNCTION sport_center.cg_finance_settlement_provenance() FROM PUBLIC,anon,authenticated,sport_center_app;
CREATE CONSTRAINT TRIGGER cg_finance_source_complete AFTER INSERT ON sport_center.corporate_gym_settlements DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sport_center.cg_finance_settlement_provenance();
-- Read-only verification for the existing queue eligibility path; no
-- finance role switching or accounting writes during the X904 policy check.
CREATE FUNCTION sport_center.cg_finance_posted_invoice(p_invoice integer,p_entry integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
 SELECT sport_center.cg_finance_runtime_allowed() AND EXISTS(
 SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b
 JOIN sport_center.corporate_gym_invoice_postings p USING(finance_request_id)
 JOIN public.accounting_entries e ON e.id=p.public_entry_id
 JOIN public.ar_subledger a ON a.sc_corporate_invoice_id=b.invoice_id AND a.company_id=1 AND a.gl_entry_id=e.id AND a.notes='sport_center:corporate-gym:v1'
 WHERE b.invoice_id=p_invoice AND e.id=p_entry AND e.company_id=1 AND e.source::text='sport_center_invoice'
 AND e.source_module='corporate_gym' AND e.source_id=b.invoice_id AND e.status::text='posted'
 AND e.is_voided IS FALSE AND e.is_reversed IS FALSE AND e.void_entry_id IS NULL AND e.total_debit=b.gross_amount AND e.total_credit=b.gross_amount)
$cg$;
REVOKE ALL ON FUNCTION sport_center.cg_finance_posted_invoice(integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION sport_center.cg_finance_posted_invoice(integer,integer) TO sport_center_app;

-- Expose only the bound invoice fields needed for AR projection. Do not grant
-- the bridge role direct SELECT on the shared company invoice table.
CREATE VIEW sport_center.cg_finance_bound_invoices WITH (security_barrier=true) AS
 SELECT i.id,i.invoice_number,i.grand_total,i.company_customer_id,b.finance_request_id,b.issued_on,b.due_on,f.contract_id
 FROM sport_center.company_invoices i
 JOIN sport_center.corporate_gym_invoice_bindings b ON b.invoice_id=i.id
 JOIN sport_center.corporate_gym_finance_requests f ON f.id=b.finance_request_id;
GRANT SELECT ON sport_center.cg_finance_bound_invoices TO sc_cg_finance_dev_v1;

-- Move only the Corporate GYM AR projection into the already-created,
-- non-inheriting finance bridge role. sport_center_app retains its pre-existing
-- central AR permissions and policies for ordinary Sport Center/BizPortal work.
DROP POLICY cg_ar_scope ON public.ar_subledger;
DROP POLICY cg_ar_select ON public.ar_subledger;
DROP POLICY cg_ar_insert ON public.ar_subledger;
DROP POLICY cg_ar_update ON public.ar_subledger;
GRANT SELECT ON public.ar_subledger TO sc_cg_finance_dev_v1;
GRANT INSERT(company_id,invoice_id,customer_id,invoice_number,invoice_date,due_date,currency,gross_amount,
 outstanding_amount,paid_amount,status,gl_entry_id,period,notes,sc_corporate_invoice_id,sc_corporate_customer_id)
 ON public.ar_subledger TO sc_cg_finance_dev_v1;
GRANT UPDATE(outstanding_amount,paid_amount,status,updated_at) ON public.ar_subledger TO sc_cg_finance_dev_v1;
GRANT USAGE ON SEQUENCE public.ar_subledger_id_seq TO sc_cg_finance_dev_v1;
CREATE POLICY cg_ar_app_legacy_scope ON public.ar_subledger AS RESTRICTIVE FOR ALL TO sport_center_app
 USING(sc_corporate_invoice_id IS NULL AND notes IS DISTINCT FROM 'sport_center:corporate-gym:v1')
 WITH CHECK(sc_corporate_invoice_id IS NULL AND notes IS DISTINCT FROM 'sport_center:corporate-gym:v1');
CREATE POLICY cg_ar_scope ON public.ar_subledger AS RESTRICTIVE FOR ALL TO sc_cg_finance_dev_v1
 USING(company_id=1 AND sc_corporate_invoice_id IS NOT NULL AND notes='sport_center:corporate-gym:v1')
 WITH CHECK(company_id=1 AND sc_corporate_invoice_id IS NOT NULL AND notes='sport_center:corporate-gym:v1');
CREATE POLICY cg_ar_select ON public.ar_subledger FOR SELECT TO sc_cg_finance_dev_v1 USING(
 company_id=1 AND sc_corporate_invoice_id IS NOT NULL AND notes='sport_center:corporate-gym:v1');
CREATE POLICY cg_ar_insert ON public.ar_subledger FOR INSERT TO sc_cg_finance_dev_v1 WITH CHECK(
 company_id=1 AND sc_corporate_invoice_id IS NOT NULL AND notes='sport_center:corporate-gym:v1'
 AND EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_bindings b JOIN sport_center.corporate_gym_invoice_postings p USING(finance_request_id)
 WHERE b.invoice_id=ar_subledger.sc_corporate_invoice_id AND p.public_entry_id=ar_subledger.gl_entry_id));
CREATE POLICY cg_ar_update ON public.ar_subledger FOR UPDATE TO sc_cg_finance_dev_v1
 USING(company_id=1 AND sc_corporate_invoice_id IS NOT NULL AND notes='sport_center:corporate-gym:v1')
 WITH CHECK(company_id=1 AND sc_corporate_invoice_id IS NOT NULL AND notes='sport_center:corporate-gym:v1');

COMMIT;
