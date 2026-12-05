-- Issue #886: read-only accounting preflight for the historical BUAN/Hilmi mismatch.
-- Run ONLY with a verified, restricted PROD reader. Never update posted journals/items.
BEGIN TRANSACTION READ ONLY;

-- The bank mutation must remain unmatched while the posted source is inconsistent.
SELECT id, company_id, transaction_date, amount, direction, status,
       journal_entry_id, sheet_config_id
  FROM public.bank_mutations
 WHERE id = 434462
   AND company_id = 1;

-- Identify immutable posted batch/journal and whether any reversal exists.
SELECT b.id AS batch_id, b.status AS batch_status, b.settlement_date,
       b.gross_amount, b.mdr_amount, b.net_amount, b.bank_mutation_id,
       b.canonical_bank_mutation_id, b.settlement_journal_id,
       j.status AS journal_status, j.is_reversal,
       (SELECT count(*) FROM sport_center.accounting_journals rev
         WHERE rev.reversal_of_id = j.id) AS reversal_journal_count,
       (SELECT count(*) FROM sport_center.payment_settlement_batches rev
         WHERE rev.reversal_of_id = b.id) AS reversal_batch_count
  FROM sport_center.payment_settlement_batches b
  LEFT JOIN sport_center.accounting_journals j
    ON j.id = b.settlement_journal_id
 WHERE b.id = 5738;

-- Show true source date and already posted membership for all four batch items.
SELECT i.payment_id, sb.order_number, sb.customer_name,
       p.amount AS gross, p.mdr_amount, p.net_amount,
       p.expected_settlement_date, p.paid_at, i.item_status
  FROM sport_center.payment_settlement_items i
  JOIN sport_center.sport_payments p ON p.id = i.payment_id
  JOIN sport_center.sport_bookings sb ON sb.id = p.booking_id
 WHERE i.settlement_id = 5738
 ORDER BY i.id;

-- Highlight date contamination without altering any posted item.
SELECT count(*) FILTER
         (WHERE p.expected_settlement_date IS DISTINCT FROM b.settlement_date::text)
           AS wrong_settlement_date_items,
       count(*) FILTER (WHERE i.item_status = 'active') AS active_items
  FROM sport_center.payment_settlement_items i
  JOIN sport_center.sport_payments p ON p.id = i.payment_id
  JOIN sport_center.payment_settlement_batches b ON b.id = i.settlement_id
 WHERE b.id = 5738;

-- Compare still-eligible Nov 4 payments, and isolate the missing BUAN net.
SELECT count(*) AS eligible_nov4_count,
       coalesce(sum(p.amount),0) AS gross,
       coalesce(sum(p.amount - coalesce(p.mdr_amount,0)),0) AS net
  FROM sport_center.sport_payments p
 WHERE p.id IN (834,843,853,858)
   AND p.status::text = 'confirmed'
   AND lower(p.payment_method) = 'qris'
   AND p.expected_settlement_date = '2026-11-04'
   AND NOT EXISTS (
     SELECT 1
       FROM sport_center.payment_settlement_items i
       JOIN sport_center.payment_settlement_batches b ON b.id = i.settlement_id
      WHERE i.payment_id = p.id AND i.item_status = 'active'
        AND b.status IN ('draft','calculated','posted','reconciled')
   );

-- Report-only blast-radius baseline: identify count, never mass-correct.
SELECT count(DISTINCT b.id) AS posted_batches_with_wrong_date,
       count(*) AS affected_items
  FROM sport_center.payment_settlement_batches b
  JOIN sport_center.payment_settlement_items i ON i.settlement_id = b.id
  JOIN sport_center.sport_payments p ON p.id = i.payment_id
 WHERE b.company_id = 1
   AND b.status IN ('posted','reconciled')
   AND i.item_status = 'active'
   AND p.expected_settlement_date IS NOT NULL
   AND p.expected_settlement_date <> b.settlement_date::text;

COMMIT;
