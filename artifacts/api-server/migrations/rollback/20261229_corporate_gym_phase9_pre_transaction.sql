-- Reverse only candidate phase 9 before any financial/source history exists.
BEGIN;
DO $cg$ BEGIN
 IF EXISTS(SELECT 1 FROM sport_center.cg_dev_bank_sync_proofs) OR EXISTS(SELECT 1 FROM sport_center.corporate_gym_invoice_postings)
 OR EXISTS(SELECT 1 FROM sport_center.corporate_gym_settlements) OR EXISTS(SELECT 1 FROM sport_center.corporate_gym_withholding_allocations)
 THEN RAISE EXCEPTION 'CG_ROLLBACK_BLOCKED_FINANCIAL_OR_SOURCE_HISTORY' USING ERRCODE='23514'; END IF;
END $cg$;
DROP VIEW public.cg_corporate_ar_aging_dev;
DROP VIEW public.cg_corporate_gl_dev;
CREATE OR REPLACE FUNCTION sport_center.cg_finance_settlement_provenance() RETURNS trigger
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

ALTER TABLE sport_center.corporate_gym_settlements DROP CONSTRAINT cg_bank_manual_sheet_only,DROP COLUMN manual_sync_proof_id;
DROP TRIGGER cg_dev_bank_proof_guard ON sport_center.cg_dev_bank_sync_proofs;
DROP FUNCTION sport_center.cg_guard_dev_bank_sync_proof();
DROP TABLE sport_center.cg_dev_bank_sync_proofs;
COMMIT;
