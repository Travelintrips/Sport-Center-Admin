-- Candidate scoped report repair for Bayu #80, reviewed deployment only.
-- This file is intentionally NOT in an automatic migration directory.
-- It changes only report calculation for an actual posted, officially linked,
-- exact-opposite pair, never posts or authorizes journals or creates an approval.
-- Before any real use, require independent Finance/release review, defined
-- cutover, unchanged catalog, test evidence and ordinary deployment controls.
BEGIN;
SET LOCAL search_path TO public,pg_catalog;
DO $bayu_view_guard$
DECLARE mismatches integer;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_attribute
   WHERE attrelid='public.accounting_entries'::regclass AND attname='source'
     AND NOT attisdropped AND atttypid=to_regtype('public.accounting_entry_source'))
 THEN RAISE EXCEPTION 'BAYU_REPORT_SOURCE_ENUM_MISMATCH'; END IF;
 SELECT count(*) INTO mismatches
 FROM (VALUES
 ('accounting_balance_sheet_v','53e541e065647ed575ddcc9402f49c3a'),
 ('accounting_profit_loss_v','7cf80a6bf4b1480352112b287eb7de0b'),
 ('accounting_trial_balance_v','8959fe60c3ece70b90ab99b886ae7a83')
 ) v(name,expected)
 LEFT JOIN pg_views p ON p.schemaname='public' AND p.viewname=v.name
 LEFT JOIN pg_class c ON c.oid=to_regclass('public.'||v.name)
 WHERE p.definition IS NULL OR md5(p.definition)<>v.expected
 OR c.reloptions IS DISTINCT FROM ARRAY['security_invoker=true']::text[];
 IF mismatches<>0 THEN RAISE EXCEPTION 'BAYU_SCOPED_REPORT_ACTUAL_PROD_BASELINE_MISMATCH'; END IF;
END
$bayu_view_guard$;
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
  WHERE ((e.status = 'posted'::accounting_entry_status) AND (
 (COALESCE(e.is_reversed,false)=false AND e.voided_at IS NULL)
 OR (
   e.id=33462 AND e.company_id=1 AND e.journal_id=8194
   AND e.source::text='sport_center_payment' AND e.source_id=540
   AND e.date=DATE '2026-09-08' AND e.entry_status::text='POSTED'
   AND e.branch_id IS NULL AND e.division_id IS NULL AND e.source_module IS NULL
   AND e.is_reversed=true AND e.voided_at IS NOT NULL AND e.void_entry_id IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM public.accounting_entries b
     WHERE b.id=e.void_entry_id AND b.id<>e.id AND b.company_id=e.company_id
       AND b.status='posted'::accounting_entry_status AND b.entry_status::text='POSTED'
       AND COALESCE(b.is_reversed,false)=false AND COALESCE(b.is_voided,false)=false
       AND b.voided_at IS NULL AND b.void_entry_id IS NULL
       AND b.source::text='historical_duplicate_reversal' AND b.source_id=e.id AND b.previous_entry_id=e.id
       AND b.journal_id=e.journal_id AND b.date>=e.date
       AND b.branch_id IS NOT DISTINCT FROM e.branch_id
       AND b.division_id IS NOT DISTINCT FROM e.division_id
       AND b.source_module IS NOT DISTINCT FROM e.source_module
       AND (SELECT count(*) FROM public.accounting_entries linked WHERE linked.void_entry_id=b.id)=1
       AND (SELECT count(*) FROM public.accounting_entry_lines l WHERE l.entry_id=e.id)=3
       AND (SELECT count(*) FROM public.accounting_entry_lines l WHERE l.entry_id=e.id AND
         ((l.id=17658 AND l.account_id=75590 AND l.debit=300000 AND l.credit=0)
         OR (l.id=17659 AND l.account_id=72354 AND l.debit=0 AND l.credit=270270)
         OR (l.id=17660 AND l.account_id=49109 AND l.debit=0 AND l.credit=29730)))=3
       AND NOT EXISTS (
         (SELECT account_id,debit,credit FROM public.accounting_entry_lines WHERE entry_id=e.id
          EXCEPT ALL SELECT account_id,credit,debit FROM public.accounting_entry_lines WHERE entry_id=b.id)
         UNION ALL
         (SELECT account_id,credit,debit FROM public.accounting_entry_lines WHERE entry_id=b.id
          EXCEPT ALL SELECT account_id,debit,credit FROM public.accounting_entry_lines WHERE entry_id=e.id)
       )
   )
 )
) AND (coa.type = ANY (ARRAY['asset'::account_type, 'liability'::account_type, 'equity'::account_type])))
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
  WHERE ((e.status = 'posted'::accounting_entry_status) AND (
 (COALESCE(e.is_reversed,false)=false AND e.voided_at IS NULL)
 OR (
   e.id=33462 AND e.company_id=1 AND e.journal_id=8194
   AND e.source::text='sport_center_payment' AND e.source_id=540
   AND e.date=DATE '2026-09-08' AND e.entry_status::text='POSTED'
   AND e.branch_id IS NULL AND e.division_id IS NULL AND e.source_module IS NULL
   AND e.is_reversed=true AND e.voided_at IS NOT NULL AND e.void_entry_id IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM public.accounting_entries b
     WHERE b.id=e.void_entry_id AND b.id<>e.id AND b.company_id=e.company_id
       AND b.status='posted'::accounting_entry_status AND b.entry_status::text='POSTED'
       AND COALESCE(b.is_reversed,false)=false AND COALESCE(b.is_voided,false)=false
       AND b.voided_at IS NULL AND b.void_entry_id IS NULL
       AND b.source::text='historical_duplicate_reversal' AND b.source_id=e.id AND b.previous_entry_id=e.id
       AND b.journal_id=e.journal_id AND b.date>=e.date
       AND b.branch_id IS NOT DISTINCT FROM e.branch_id
       AND b.division_id IS NOT DISTINCT FROM e.division_id
       AND b.source_module IS NOT DISTINCT FROM e.source_module
       AND (SELECT count(*) FROM public.accounting_entries linked WHERE linked.void_entry_id=b.id)=1
       AND (SELECT count(*) FROM public.accounting_entry_lines l WHERE l.entry_id=e.id)=3
       AND (SELECT count(*) FROM public.accounting_entry_lines l WHERE l.entry_id=e.id AND
         ((l.id=17658 AND l.account_id=75590 AND l.debit=300000 AND l.credit=0)
         OR (l.id=17659 AND l.account_id=72354 AND l.debit=0 AND l.credit=270270)
         OR (l.id=17660 AND l.account_id=49109 AND l.debit=0 AND l.credit=29730)))=3
       AND NOT EXISTS (
         (SELECT account_id,debit,credit FROM public.accounting_entry_lines WHERE entry_id=e.id
          EXCEPT ALL SELECT account_id,credit,debit FROM public.accounting_entry_lines WHERE entry_id=b.id)
         UNION ALL
         (SELECT account_id,credit,debit FROM public.accounting_entry_lines WHERE entry_id=b.id
          EXCEPT ALL SELECT account_id,debit,credit FROM public.accounting_entry_lines WHERE entry_id=e.id)
       )
   )
 )
) AND (coa.type = ANY (ARRAY['revenue'::account_type, 'expense'::account_type])))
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
  WHERE ((e.status = 'posted'::accounting_entry_status) AND (
 (COALESCE(e.is_reversed,false)=false AND e.voided_at IS NULL)
 OR (
   e.id=33462 AND e.company_id=1 AND e.journal_id=8194
   AND e.source::text='sport_center_payment' AND e.source_id=540
   AND e.date=DATE '2026-09-08' AND e.entry_status::text='POSTED'
   AND e.branch_id IS NULL AND e.division_id IS NULL AND e.source_module IS NULL
   AND e.is_reversed=true AND e.voided_at IS NOT NULL AND e.void_entry_id IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM public.accounting_entries b
     WHERE b.id=e.void_entry_id AND b.id<>e.id AND b.company_id=e.company_id
       AND b.status='posted'::accounting_entry_status AND b.entry_status::text='POSTED'
       AND COALESCE(b.is_reversed,false)=false AND COALESCE(b.is_voided,false)=false
       AND b.voided_at IS NULL AND b.void_entry_id IS NULL
       AND b.source::text='historical_duplicate_reversal' AND b.source_id=e.id AND b.previous_entry_id=e.id
       AND b.journal_id=e.journal_id AND b.date>=e.date
       AND b.branch_id IS NOT DISTINCT FROM e.branch_id
       AND b.division_id IS NOT DISTINCT FROM e.division_id
       AND b.source_module IS NOT DISTINCT FROM e.source_module
       AND (SELECT count(*) FROM public.accounting_entries linked WHERE linked.void_entry_id=b.id)=1
       AND (SELECT count(*) FROM public.accounting_entry_lines l WHERE l.entry_id=e.id)=3
       AND (SELECT count(*) FROM public.accounting_entry_lines l WHERE l.entry_id=e.id AND
         ((l.id=17658 AND l.account_id=75590 AND l.debit=300000 AND l.credit=0)
         OR (l.id=17659 AND l.account_id=72354 AND l.debit=0 AND l.credit=270270)
         OR (l.id=17660 AND l.account_id=49109 AND l.debit=0 AND l.credit=29730)))=3
       AND NOT EXISTS (
         (SELECT account_id,debit,credit FROM public.accounting_entry_lines WHERE entry_id=e.id
          EXCEPT ALL SELECT account_id,credit,debit FROM public.accounting_entry_lines WHERE entry_id=b.id)
         UNION ALL
         (SELECT account_id,credit,debit FROM public.accounting_entry_lines WHERE entry_id=b.id
          EXCEPT ALL SELECT account_id,debit,credit FROM public.accounting_entry_lines WHERE entry_id=e.id)
       )
   )
 )
))
  GROUP BY e.company_id, e.branch_id, e.division_id, coa.id, coa.code, coa.name, coa.type;
COMMIT;
