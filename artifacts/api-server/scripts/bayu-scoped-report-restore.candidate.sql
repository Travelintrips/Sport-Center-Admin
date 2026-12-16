-- Candidate rollback before financial posting ONLY; reviewed deployment only.
-- It cannot undo financial posting, and refuses once any linked offset exists.
BEGIN;
SET LOCAL search_path TO public,pg_catalog;
LOCK TABLE public.accounting_entries, public.fleet_ledger_entries IN SHARE MODE NOWAIT;
DO $bayu_restore_guard$
DECLARE mismatches integer;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.accounting_entries WHERE id=33462 AND company_id=1
   AND source_id=540 AND status='posted'::accounting_entry_status
   AND COALESCE(is_reversed,false)=false AND COALESCE(is_voided,false)=false
   AND voided_at IS NULL AND void_entry_id IS NULL)
 OR EXISTS (SELECT 1 FROM public.accounting_entries WHERE
   previous_entry_id=33462 OR (source::text='historical_duplicate_reversal' AND source_id=33462))
 OR EXISTS (SELECT 1 FROM public.fleet_ledger_entries WHERE company_id=1
   AND source_type='historical_duplicate_reversal' AND source_id=33462)
 THEN RAISE EXCEPTION 'BAYU_REPORT_RESTORE_REFUSED_FINANCIAL_PAIR_EXISTS_OR_SOURCE_DRIFT'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_attribute
   WHERE attrelid='public.accounting_entries'::regclass AND attname='source'
     AND NOT attisdropped AND atttypid=to_regtype('public.accounting_entry_source'))
 THEN RAISE EXCEPTION 'BAYU_REPORT_SOURCE_ENUM_MISMATCH'; END IF;
 SELECT count(*) INTO mismatches
 FROM (VALUES ('accounting_balance_sheet_v','01daeaf06c8f4ab98d80669eac52d774'),
 ('accounting_profit_loss_v','b7a69cad670f8bcbb4f74ed0e582912c'),
 ('accounting_trial_balance_v','b57e4ff57b9309c8e3f61bb17e54cc6f')) v(name,expected)
 LEFT JOIN pg_views p ON p.schemaname='public' AND p.viewname=v.name
 LEFT JOIN pg_class c ON c.oid=to_regclass('public.'||v.name)
 WHERE p.definition IS NULL OR md5(p.definition)<>v.expected
 OR c.reloptions IS DISTINCT FROM ARRAY['security_invoker=true']::text[];
 IF mismatches<>0 THEN RAISE EXCEPTION 'BAYU_REPORT_RESTORE_CANDIDATE_BASELINE_MISMATCH'; END IF;
END
$bayu_restore_guard$;
CREATE OR REPLACE VIEW public.accounting_balance_sheet_v WITH (security_invoker=true) AS
 SELECT e.company_id,
    e.branch_id,
    e.division_id,
    coa.type AS account_type,
    coa.id AS account_id,
    coa.code AS account_code,
    coa.name AS account_name,
    sum(el.debit) AS total_debit,
    sum(el.credit) AS total_credit,
        CASE
            WHEN (coa.type = 'asset'::account_type) THEN (sum(el.debit) - sum(el.credit))
            WHEN (coa.type = ANY (ARRAY['liability'::account_type, 'equity'::account_type])) THEN (sum(el.credit) - sum(el.debit))
            ELSE (0)::numeric
        END AS balance
   FROM ((accounting_entry_lines el
     JOIN accounting_entries e ON ((e.id = el.entry_id)))
     JOIN chart_of_accounts coa ON ((coa.id = el.account_id)))
  WHERE ((e.status = 'posted'::accounting_entry_status) AND (COALESCE(e.is_reversed, false) = false) AND (e.voided_at IS NULL) AND (coa.type = ANY (ARRAY['asset'::account_type, 'liability'::account_type, 'equity'::account_type])))
  GROUP BY e.company_id, e.branch_id, e.division_id, coa.type, coa.id, coa.code, coa.name;

CREATE OR REPLACE VIEW public.accounting_profit_loss_v WITH (security_invoker=true) AS
 SELECT e.company_id,
    e.branch_id,
    e.division_id,
    e.source_module,
    to_char((e.date)::timestamp with time zone, 'YYYY-MM'::text) AS period,
    coa.type AS account_type,
    coa.id AS account_id,
    coa.code AS account_code,
    coa.name AS account_name,
    sum(el.debit) AS total_debit,
    sum(el.credit) AS total_credit,
        CASE
            WHEN (coa.type = 'revenue'::account_type) THEN (sum(el.credit) - sum(el.debit))
            WHEN (coa.type = 'expense'::account_type) THEN (sum(el.debit) - sum(el.credit))
            ELSE (0)::numeric
        END AS net_amount
   FROM ((accounting_entry_lines el
     JOIN accounting_entries e ON ((e.id = el.entry_id)))
     JOIN chart_of_accounts coa ON ((coa.id = el.account_id)))
  WHERE ((e.status = 'posted'::accounting_entry_status) AND (COALESCE(e.is_reversed, false) = false) AND (e.voided_at IS NULL) AND (coa.type = ANY (ARRAY['revenue'::account_type, 'expense'::account_type])))
  GROUP BY e.company_id, e.branch_id, e.division_id, e.source_module, (to_char((e.date)::timestamp with time zone, 'YYYY-MM'::text)), coa.type, coa.id, coa.code, coa.name;

CREATE OR REPLACE VIEW public.accounting_trial_balance_v WITH (security_invoker=true) AS
 SELECT e.company_id,
    e.branch_id,
    e.division_id,
    coa.id AS account_id,
    coa.code AS account_code,
    coa.name AS account_name,
    coa.type AS account_type,
    sum(el.debit) AS total_debit,
    sum(el.credit) AS total_credit,
    (sum(el.debit) - sum(el.credit)) AS balance
   FROM ((accounting_entry_lines el
     JOIN accounting_entries e ON ((e.id = el.entry_id)))
     JOIN chart_of_accounts coa ON ((coa.id = el.account_id)))
  WHERE ((e.status = 'posted'::accounting_entry_status) AND (COALESCE(e.is_reversed, false) = false) AND (e.voided_at IS NULL))
  GROUP BY e.company_id, e.branch_id, e.division_id, coa.id, coa.code, coa.name, coa.type;
COMMIT;
