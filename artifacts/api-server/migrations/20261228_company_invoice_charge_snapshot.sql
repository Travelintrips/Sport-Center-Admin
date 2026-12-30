-- New invoice-item snapshots only; no booking mutation and no historical backfill.
ALTER TABLE sport_center.company_invoice_items
  ADD COLUMN IF NOT EXISTS additional_charges_snapshot jsonb;
