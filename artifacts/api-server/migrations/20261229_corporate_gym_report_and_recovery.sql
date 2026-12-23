-- Candidate DEV only. Never enable a sheet configuration or any worker.
BEGIN;
CREATE TABLE sport_center.cg_dev_bank_sync_proofs(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 mutation_id integer NOT NULL REFERENCES public.bank_mutations(id) ON DELETE RESTRICT,
 config_id integer NOT NULL REFERENCES public.bank_sheet_configs(id) ON DELETE RESTRICT,
 bank_account_id integer NOT NULL, canonical_key text NOT NULL CHECK(canonical_key ~ '^[0-9a-f]{64}$'),
 source_row_number integer NOT NULL CHECK(source_row_number>=2), run_id uuid NOT NULL,
 manifest_sha256 text NOT NULL CHECK(manifest_sha256 ~ '^[0-9a-f]{64}$'), observed_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(mutation_id,config_id,canonical_key)
);
ALTER TABLE sport_center.cg_dev_bank_sync_proofs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sport_center.cg_dev_bank_sync_proofs FROM PUBLIC,anon,authenticated,sport_center_app,sc_cg_finance_dev_v1;
GRANT SELECT ON sport_center.cg_dev_bank_sync_proofs TO sc_cg_finance_dev_v1;
CREATE POLICY cg_bank_proof_read ON sport_center.cg_dev_bank_sync_proofs FOR SELECT TO sc_cg_finance_dev_v1 USING(sport_center.cg_finance_runtime_allowed());
-- Only the existing DEV DB administrator's separately approved manual source
-- sync runner may insert receipts. No app or finance reader can forge them.
CREATE FUNCTION sport_center.cg_guard_dev_bank_sync_proof() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
BEGIN
 IF TG_OP<>'INSERT' OR session_user<>'postgres' THEN RAISE EXCEPTION 'CG_DEV_BANK_PROOF_APPEND_ONLY' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.bank_mutations m JOIN public.bank_sheet_configs c ON c.id=m.sheet_config_id
   WHERE m.id=NEW.mutation_id AND c.id=NEW.config_id AND c.bank_account_id=NEW.bank_account_id AND m.bank_account_id=c.bank_account_id::text
   AND c.company_id=1 AND m.company_id=1 AND NOT c.is_active AND lower(btrim(c.tab_name))='mutasidev'
   AND m.source='google_sheet' AND m.source_classification='actual_bank_mutation' AND m.canonical_key=NEW.canonical_key AND m.direction='IN'
   AND m.status='unmatched' AND NOT m.accounting_posted AND m.journal_entry_id IS NULL AND NOT m.suspected_duplicate
   AND m.import_row_id IS NULL AND m.import_batch_id IS NULL AND m.credit_amount=m.amount AND m.debit_amount=0
   AND m.canonical_key=encode(sha256(convert_to(concat_ws('|','1',m.bank_account_id,m.transaction_date,'0',(m.credit_amount*100)::bigint::text,btrim(regexp_replace(regexp_replace(upper(COALESCE(m.description,'')),'[[:space:]]+',' ','g'),'[^A-Z0-9 ]','','g'))),'UTF8')),'hex')
   AND NOT EXISTS(SELECT 1 FROM public.bank_reconciliation_matches x WHERE x.mutation_id=m.id AND x.status IN('approved','posted','reconciled'))
  ) THEN RAISE EXCEPTION 'CG_DEV_BANK_PROOF_SOURCE_NOT_VERIFIED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $cg$;
REVOKE ALL ON FUNCTION sport_center.cg_guard_dev_bank_sync_proof() FROM PUBLIC,anon,authenticated,sport_center_app,sc_cg_finance_dev_v1;
CREATE TRIGGER cg_dev_bank_proof_guard BEFORE INSERT OR UPDATE OR DELETE ON sport_center.cg_dev_bank_sync_proofs FOR EACH ROW EXECUTE FUNCTION sport_center.cg_guard_dev_bank_sync_proof();
ALTER TABLE sport_center.corporate_gym_settlements ADD COLUMN manual_sync_proof_id bigint REFERENCES sport_center.cg_dev_bank_sync_proofs(id) ON DELETE RESTRICT;
ALTER TABLE sport_center.corporate_gym_settlements ADD CONSTRAINT cg_bank_manual_sheet_only CHECK(manual_sync_proof_id IS NULL OR bank_source='google_sheet');
CREATE OR REPLACE FUNCTION sport_center.cg_finance_settlement_provenance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.bank_mutations m WHERE m.id=NEW.mutation_id AND m.company_id=1
  AND m.source=NEW.bank_source AND m.canonical_key=NEW.canonical_key AND m.mutation_key=NEW.mutation_key
  AND m.direction='IN' AND NOT m.suspected_duplicate AND m.credit_amount=NEW.settled_amount AND m.debit_amount=0
  AND m.amount=NEW.settled_amount AND m.transaction_date=NEW.bank_date::text
  AND ((NEW.bank_source='bank_import' AND NEW.manual_sync_proof_id IS NULL AND m.import_batch_id=NEW.import_batch_id AND m.import_row_id=NEW.import_row_id AND m.sheet_config_id IS NULL
   AND EXISTS(SELECT 1 FROM public.bank_mutation_imports r WHERE r.id=NEW.import_row_id AND r.import_batch_id=NEW.import_batch_id AND r.unique_key=NEW.mutation_key AND r.company_id=1 AND (r.bank_account_id IS NULL OR r.bank_account_id::text=m.bank_account_id)
     AND r.transaction_date=NEW.bank_date AND r.credit=NEW.settled_amount AND COALESCE(r.debit,0)=0 AND r.journal_entry_id=NEW.public_entry_id AND r.reconciliation_status='RECONCILED'))
   OR (NEW.bank_source='google_sheet' AND m.source_classification='actual_bank_mutation' AND m.sheet_config_id=NEW.sheet_config_id AND m.import_batch_id IS NULL AND m.import_row_id IS NULL
   AND m.canonical_key=encode(sha256(convert_to(concat_ws('|','1',m.bank_account_id,m.transaction_date,'0',(m.credit_amount*100)::bigint::text,btrim(regexp_replace(regexp_replace(upper(COALESCE(m.description,'')),'[[:space:]]+',' ','g'),'[^A-Z0-9 ]','','g'))),'UTF8')),'hex')
   AND EXISTS(SELECT 1 FROM public.bank_sheet_configs c WHERE c.id=NEW.sheet_config_id AND c.company_id=1 AND c.bank_account_id::text=m.bank_account_id AND lower(btrim(c.tab_name))='mutasidev' AND ((c.is_active AND c.last_sync_status IN('ok','success') AND c.last_synced_at IS NOT NULL AND NEW.manual_sync_proof_id IS NULL)
    OR (NOT c.is_active AND EXISTS(SELECT 1 FROM sport_center.cg_dev_bank_sync_proofs z WHERE z.id=NEW.manual_sync_proof_id AND z.mutation_id=m.id AND z.config_id=c.id AND z.canonical_key=m.canonical_key AND z.bank_account_id=c.bank_account_id)))))))
  OR NOT EXISTS(SELECT 1 FROM public.bank_reconciliation_audit a WHERE a.mutation_id=NEW.mutation_id AND a.action='CANONICAL_POSTED' AND a.meta->>'source_module'='corporate_gym' AND a.meta->>'journal_entry_id'=NEW.public_entry_id::text AND a.meta->>'canonical_key'=NEW.canonical_key)
 THEN RAISE EXCEPTION 'CG_FINANCE_CANONICAL_PROVENANCE_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $cg$;

-- Read-only central reporting boundary. The existing BizPortal CST finance
-- login already uses company-specific RLS. No new base-table privileges.
CREATE VIEW public.cg_corporate_gl_dev WITH(security_invoker=true,security_barrier=true) AS
 SELECT a.sc_corporate_invoice_id AS invoice_id,a.invoice_number,e.id AS entry_id,e.entry_number,e.date AS entry_date,
 e.source::text AS source,e.total_debit AS header_debit,e.total_credit AS header_credit,l.id AS line_id,c.code AS account_code,c.name AS account_name,
 l.debit,l.credit
 FROM public.ar_subledger a JOIN public.accounting_entries e ON e.company_id=1 AND e.source_module='corporate_gym' AND
 ((e.id=a.gl_entry_id AND e.source::text='sport_center_invoice' AND e.source_id=a.sc_corporate_invoice_id) OR
 (e.source::text IN('bank_reconciliation','sport_center_corporate_withholding') AND e.governance_flags->>'invoiceId'=a.sc_corporate_invoice_id::text))
 JOIN public.accounting_entry_lines l ON l.entry_id=e.id AND l.company_id=1
 JOIN public.chart_of_accounts c ON c.id=l.account_id AND c.company_id=1
 WHERE a.company_id=1 AND a.notes='sport_center:corporate-gym:v1' AND a.sc_corporate_invoice_id IS NOT NULL AND a.invoice_id IS NULL
 AND e.status::text='posted' AND e.is_voided IS FALSE AND e.is_reversed IS FALSE AND e.void_entry_id IS NULL;
CREATE VIEW public.cg_corporate_ar_aging_dev WITH(security_invoker=true,security_barrier=true) AS
 WITH gl AS (
  SELECT invoice_id,sum(debit-credit) FILTER(WHERE account_code='1-1030-CST') AS ar_balance,
   COALESCE(sum(credit-debit) FILTER(WHERE account_code='1-1030-CST' AND source='bank_reconciliation'),0) AS cash_paid,
   COALESCE(sum(credit-debit) FILTER(WHERE account_code='1-1030-CST' AND source='sport_center_corporate_withholding'),0) AS withheld,
   COALESCE(sum(debit-credit) FILTER(WHERE account_code='1-1030-CST' AND source='sport_center_invoice'),0) AS gross
   FROM public.cg_corporate_gl_dev GROUP BY invoice_id
 ), journals AS (
  SELECT invoice_id,bool_and(balanced) AS balanced FROM (
    SELECT invoice_id,entry_id,sum(debit)=max(header_debit) AND sum(credit)=max(header_credit) AND sum(debit)=sum(credit) AS balanced
    FROM public.cg_corporate_gl_dev GROUP BY invoice_id,entry_id
  ) x GROUP BY invoice_id
 )
 SELECT a.sc_corporate_invoice_id AS invoice_id,a.sc_corporate_customer_id AS customer_id,a.invoice_number,a.invoice_date,a.due_date,a.gross_amount,
 a.outstanding_amount,a.paid_amount,a.status,(now() AT TIME ZONE 'Asia/Jakarta')::date AS as_of,
 CASE WHEN a.outstanding_amount=0 THEN 'paid' WHEN (now() AT TIME ZONE 'Asia/Jakarta')::date<=a.due_date THEN 'not_due'
 WHEN (now() AT TIME ZONE 'Asia/Jakarta')::date-a.due_date<=30 THEN '1_30' WHEN (now() AT TIME ZONE 'Asia/Jakarta')::date-a.due_date<=60 THEN '31_60'
 WHEN (now() AT TIME ZONE 'Asia/Jakarta')::date-a.due_date<=90 THEN '61_90' ELSE 'over_90' END AS bucket,
 gl.ar_balance,gl.cash_paid,gl.withheld,COALESCE(j.balanced AND gl.ar_balance=a.outstanding_amount AND gl.cash_paid+gl.withheld=a.paid_amount AND gl.gross=a.gross_amount,false) AS verified
 FROM public.ar_subledger a LEFT JOIN gl ON gl.invoice_id=a.sc_corporate_invoice_id LEFT JOIN journals j ON j.invoice_id=a.sc_corporate_invoice_id
 WHERE a.company_id=1 AND a.notes='sport_center:corporate-gym:v1' AND a.invoice_id IS NULL AND a.sc_corporate_invoice_id IS NOT NULL;
REVOKE ALL ON public.cg_corporate_gl_dev,public.cg_corporate_ar_aging_dev FROM PUBLIC,anon,authenticated,sport_center_app,sc_cg_finance_dev_v1;
GRANT SELECT ON public.cg_corporate_gl_dev,public.cg_corporate_ar_aging_dev TO bizportal_finance_cst_login_dev;
COMMIT;
