-- Refund accounting uses existing backend table/sequence grants. Add only the
-- missing row policies; public/anon/authenticated receive no additional access.
-- A company belongs to this finance boundary when a canonical confirmed Sport
-- Center payment identifies it. Original confirmed payments remain unchanged
-- after refund, so the scope does not disappear when a receipt completes.

ALTER TABLE public.company_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_mutations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_period_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_closings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fleet_ledger_entries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sc_refund_bank_account_read ON public.company_bank_accounts;
CREATE POLICY sc_refund_bank_account_read ON public.company_bank_accounts
FOR SELECT TO sport_center_app
USING (
  is_active AND account_type='bank' AND upper(currency)='IDR'
  AND EXISTS (
    SELECT 1 FROM sport_center.sport_payments p
    WHERE p.company_id=company_bank_accounts.company_id AND p.status='confirmed'
  )
);

DROP POLICY IF EXISTS sc_refund_bank_evidence_read ON public.bank_mutations;
CREATE POLICY sc_refund_bank_evidence_read ON public.bank_mutations
FOR SELECT TO sport_center_app
USING (
  direction='OUT'
  AND EXISTS (
    SELECT 1 FROM public.company_bank_accounts a
    JOIN sport_center.sport_payments p ON p.company_id=a.company_id AND p.status='confirmed'
    WHERE a.is_active AND a.account_type='bank' AND upper(a.currency)='IDR'
      AND (bank_mutations.company_id IS NULL OR bank_mutations.company_id=a.company_id)
      AND (bank_mutations.bank_account_id=a.id::text OR bank_mutations.bank_account_id=a.account_number)
  )
);

DROP POLICY IF EXISTS sc_refund_financial_period_read ON public.financial_periods;
CREATE POLICY sc_refund_financial_period_read ON public.financial_periods
FOR SELECT TO sport_center_app
USING (
  EXISTS (SELECT 1 FROM sport_center.sport_payments p
    WHERE p.company_id=financial_periods.company_id AND p.status='confirmed')
);

DROP POLICY IF EXISTS sc_refund_accounting_period_read ON public.accounting_period_locks;
CREATE POLICY sc_refund_accounting_period_read ON public.accounting_period_locks
FOR SELECT TO sport_center_app
USING (
  company_id=0 OR EXISTS (SELECT 1 FROM sport_center.sport_payments p
    WHERE p.company_id=accounting_period_locks.company_id AND p.status='confirmed')
);

DROP POLICY IF EXISTS sc_refund_financial_closing_read ON public.financial_closings;
CREATE POLICY sc_refund_financial_closing_read ON public.financial_closings
FOR SELECT TO sport_center_app
USING (
  EXISTS (SELECT 1 FROM sport_center.sport_payments p
    WHERE p.company_id=financial_closings.company_id AND p.status='confirmed')
);

-- The existing public GL trigger is SECURITY INVOKER and projects each entry
-- line into fleet_ledger_entries. Its catch-and-warn behavior must not silently
-- lose refund lines. Permit only the two owned refund sources, backed by a
-- live Sport Center request and the existing public refund receipt.
DROP POLICY IF EXISTS sc_refund_ledger_projection_read ON public.fleet_ledger_entries;
CREATE POLICY sc_refund_ledger_projection_read ON public.fleet_ledger_entries
FOR SELECT TO sport_center_app
USING (
  source_type IN ('sport_center_booking_refund','sport_center_refund')
  AND EXISTS (
    SELECT 1 FROM public.sport_refunds r
    JOIN sport_center.booking_refund_requests q ON q.id=r.sc_refund_request_id
    WHERE r.id=fleet_ledger_entries.source_id
      AND r.company_id=fleet_ledger_entries.company_id
  )
);

DROP POLICY IF EXISTS sc_refund_ledger_projection_insert ON public.fleet_ledger_entries;
CREATE POLICY sc_refund_ledger_projection_insert ON public.fleet_ledger_entries
FOR INSERT TO sport_center_app
WITH CHECK (
  source_type IN ('sport_center_booking_refund','sport_center_refund')
  AND EXISTS (
    SELECT 1 FROM public.sport_refunds r
    JOIN sport_center.booking_refund_requests q ON q.id=r.sc_refund_request_id
    WHERE r.id=fleet_ledger_entries.source_id
      AND r.company_id=fleet_ledger_entries.company_id
      AND r.status='pending' AND q.status='pending'
  )
);
