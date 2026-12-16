-- Candidate SELECT only, not a migration, role policy, runtime endpoint or grant.
-- The caller must already be authorized to read every required source row.
-- Existing RLS is authoritative: this query never changes roles or permissions.
-- Only execute in a caller-owned read-only, consistent DEV review transaction.
WITH review_tx AS (
 SELECT current_setting('transaction_read_only')='on' AND current_setting('transaction_isolation') IN ('repeatable read','serializable')
   AND to_regclass('sport_center.qris_email_transactions_dev') IS NOT NULL
   AND to_regclass('sport_center.qris_email_transactions') IS NULL AS eligible
), headers AS (
 SELECT id,company_id,journal_id,source_id,source::text AS source,status::text AS status,date::text AS date,
   entry_number,previous_entry_id,void_entry_id,is_reversed,is_voided,voided_at::text AS voided_at,total_debit::text AS total_debit,total_credit::text AS total_credit
 FROM public.accounting_entries WHERE company_id=1 AND id IN (33443,33462) AND (SELECT eligible FROM review_tx)
), lines AS (
 SELECT l.id,l.entry_id,l.company_id,l.account_id,l.debit::text AS debit,l.credit::text AS credit
 FROM public.accounting_entry_lines l JOIN headers h ON h.id=l.entry_id
), fleet AS (
 SELECT f.id::text AS id,f.company_id,f.source_id,f.source_type,f.source_ref,f.account_id,f.debit::text AS debit,f.credit::text AS credit,f.ledger_date::text AS ledger_date,f.period,f.is_voided
 FROM public.fleet_ledger_entries f JOIN headers h ON f.source_ref=h.entry_number
 WHERE f.company_id=1
)
SELECT jsonb_build_object('entries',(SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.id),'[]') FROM headers h),
 'publicLines',(SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id),'[]') FROM lines l),
 'fleetLines',(SELECT coalesce(jsonb_agg(to_jsonb(f) ORDER BY f.id),'[]') FROM fleet f),
 'existingPublicOffsets',(SELECT count(*)::int FROM public.accounting_entries e WHERE e.company_id=1 AND (e.previous_entry_id IN (33443,33462) OR (e.source::text='historical_duplicate_reversal' AND e.source_id IN (33443,33462)))),
 'existingFleetOffsets',(SELECT count(*)::int FROM public.fleet_ledger_entries f WHERE f.company_id=1 AND f.source_type='historical_duplicate_reversal' AND f.source_id IN (33443,33462))) AS evidence
FROM review_tx WHERE eligible;
