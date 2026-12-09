-- Isolated real-PostgreSQL refund fixture. Never apply to a hosted database.
-- Captured schema/guard contracts: main a3cfbac226ac758c1f31dd02847cf355cddceb5b.
-- The outer HTTP harness creates sport_center.sport_bookings/sport_payments,
-- companies(id=5,code=CST), and the unprivileged sport_center_app role.
-- Load this fixture BEFORE the refund workflow migration.


DO $$ BEGIN CREATE TYPE public.accounting_entry_source AS ENUM ('manual','sales_invoice','purchase_bill','sales_payment','purchase_payment','pos_sale','ecommerce_order','stock_received','manual_payment','reversal','cogs_delivery','purchase_return','sales_return','opname_adjust','damage_adjust','grn_receipt','sport_center_booking','sport_center_refund','sport_center_membership','sport_center_booking_refund','sport_center_operational_expense','sport_center_booking_reversal','logistic_vendor_cost','bank_mutation_import','payroll','tenant_rent_payment','tenant_sc_payment','tenant_rent_reversal','other_income','operational_expense','marketplace_commission','payroll_payment','sport_center_membership_reversal','kasbon','sport_center_ppn_correction','sport_center_amount_correction','bank_reconciliation','bank_reconciliation_void','closing_entry','fund_transfer','fleet_cash_payment','sport_center_group_booking','sport_center_qris_mdr','sport_center_payment','logistics_payment','trading_payment','travel_payment','hrd_salary_payment','historical_duplicate_reversal'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE public.accounting_entry_status AS ENUM ('draft','posted','pending_approval','approved','rejected','voided'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE sport_center.bank_mutation_status AS ENUM ('unmatched','need_review','auto_matched','matched','duplicate_need_review','approved','rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE sport_center.recon_candidate_type AS ENUM ('payment','order','invoice','expense'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE sport_center.recon_match_status AS ENUM ('candidate','approved','rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE public.account_type AS ENUM ('asset','liability','equity','income','revenue','expense'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE public.journal_type AS ENUM ('general','sales','purchase','bank','cash'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.chart_of_accounts (
  id serial PRIMARY KEY,
  code text NOT NULL,
  name text NOT NULL,
  type public.account_type,
  parent_id integer,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamp NOT NULL DEFAULT now(),
  company_id integer,
  account_type text NOT NULL DEFAULT 'other'::text,
  subtype text,
  normal_balance text NOT NULL DEFAULT 'DEBIT'::text,
  account_category text NOT NULL DEFAULT 'ASSET'::text,
  is_postable boolean NOT NULL DEFAULT true,
  is_header boolean NOT NULL DEFAULT false,
  effective_from timestamptz,
  effective_to timestamptz,
  status text NOT NULL DEFAULT 'ACTIVE'::text,
  version integer NOT NULL DEFAULT 1,
  created_by text,
  updated_by text,
  approved_by text,
  approved_at timestamptz,
  rejected_by text,
  rejected_at timestamptz,
  rejection_reason text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.accounting_journals (
  id serial PRIMARY KEY,
  code text NOT NULL,
  name text NOT NULL,
  type public.journal_type NOT NULL,
  default_debit_account_id integer,
  default_credit_account_id integer,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamp NOT NULL DEFAULT now(),
  company_id integer
);

CREATE TABLE IF NOT EXISTS public.company_bank_accounts (
  id serial PRIMARY KEY,
  company_id integer NOT NULL,
  name text NOT NULL,
  account_type text NOT NULL DEFAULT 'bank'::text,
  bank_name text,
  account_number text,
  currency text NOT NULL DEFAULT 'IDR'::text,
  coa_id integer,
  is_active boolean NOT NULL DEFAULT true,
  notes text,
  created_by_id text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  branch_id integer,
  account_holder text,
  minimum_balance numeric DEFAULT 0,
  bank_branch text,
  swift_code text,
  iban text,
  virtual_account_prefix text,
  reconciliation_method text DEFAULT 'MANUAL'::text,
  is_default boolean DEFAULT false,
  opening_balance numeric DEFAULT 0,
  description text,
  category_id integer,
  currency_code text DEFAULT 'IDR'::text,
  exchange_rate numeric DEFAULT 1,
  base_currency text DEFAULT 'IDR'::text,
  updated_by text
);

CREATE TABLE IF NOT EXISTS public.sport_bookings (
  id serial PRIMARY KEY,
  company_id integer,
  booking_number text NOT NULL,
  customer_id integer,
  customer_name text NOT NULL,
  customer_phone text,
  facility_id integer,
  facility_name text NOT NULL,
  booking_date date NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  duration_hours numeric NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'pending'::text,
  payment_status text NOT NULL DEFAULT 'unpaid'::text,
  base_amount numeric NOT NULL DEFAULT 0,
  discount_amount numeric NOT NULL DEFAULT 0,
  total_amount numeric NOT NULL DEFAULT 0,
  promo_id integer,
  promo_code text,
  notes text,
  checked_in_at timestamptz,
  checked_in_by text,
  cancelled_at timestamptz,
  cancelled_reason text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  tax_rate numeric NOT NULL DEFAULT 0,
  tax_amount numeric NOT NULL DEFAULT 0,
  customer_email text,
  sc_booking_id integer
);

CREATE TABLE IF NOT EXISTS public.sport_payments (
  id serial PRIMARY KEY,
  company_id integer,
  booking_id integer,
  payment_number text NOT NULL,
  amount numeric NOT NULL,
  method text NOT NULL DEFAULT 'cash'::text,
  status text NOT NULL DEFAULT 'pending'::text,
  paid_at timestamptz,
  notes text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  payment_type text NOT NULL DEFAULT 'booking'::text,
  member_id integer,
  customer_id integer,
  tax_rate numeric NOT NULL DEFAULT 0,
  tax_amount numeric NOT NULL DEFAULT 0,
  source text NOT NULL DEFAULT 'SPORT_CENTER'::text,
  posting_status text NOT NULL DEFAULT 'unposted'::text,
  accounting_payment_id integer,
  journal_id integer,
  posted_to_accounting_at timestamptz,
  posting_error text,
  mdr_rate numeric NOT NULL DEFAULT 0,
  mdr_amount numeric NOT NULL DEFAULT 0,
  tax_withheld_amount numeric NOT NULL DEFAULT 0,
  other_fee_amount numeric NOT NULL DEFAULT 0,
  net_amount numeric NOT NULL DEFAULT 0,
  settlement_reference text,
  settlement_date date,
  settlement_status text NOT NULL DEFAULT 'unsettled'::text,
  mdr_posting_status text NOT NULL DEFAULT 'unposted'::text,
  mdr_accounting_entry_id integer,
  mdr_posted_at timestamptz,
  mdr_posting_error text,
  bank_account_id integer,
  settlement_rule_version text,
  provider_code text NOT NULL DEFAULT 'unknown'::text,
  entry_id bigint,
  source_payment_id bigint,
  payment_provider text,
  provider_reference text,
  provider_order_id text,
  merchant_trade_no text,
  provider_trade_no text,
  expected_settlement_date text,
  provider_id text,
  external_bank_account_id text,
  source_schema text,
  source_table text
);

CREATE TABLE IF NOT EXISTS public.sport_refunds (
  id serial PRIMARY KEY,
  company_id integer,
  booking_id integer NOT NULL,
  payment_id integer,
  customer_id integer,
  refund_number text NOT NULL,
  refund_amount numeric NOT NULL,
  refund_reason text,
  status text NOT NULL DEFAULT 'pending'::text,
  processed_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.accounting_entries (
  id serial PRIMARY KEY,
  entry_number text NOT NULL,
  journal_id integer NOT NULL,
  date date NOT NULL,
  ref text,
  description text,
  status public.accounting_entry_status NOT NULL DEFAULT 'posted'::accounting_entry_status,
  source public.accounting_entry_source NOT NULL DEFAULT 'manual'::accounting_entry_source,
  source_id integer,
  total_debit numeric NOT NULL DEFAULT '0'::numeric,
  total_credit numeric NOT NULL DEFAULT '0'::numeric,
  created_by_id text,
  created_at timestamp NOT NULL DEFAULT now(),
  company_id integer NOT NULL,
  cost_center_id integer,
  facility_id integer,
  expense_category text,
  approved_by text,
  approved_at timestamptz,
  cancelled_by text,
  cancelled_at timestamptz,
  cancel_reason text,
  is_locked boolean NOT NULL DEFAULT false,
  locked_at timestamptz,
  locked_by text,
  system_override boolean NOT NULL DEFAULT false,
  override_reason text,
  override_by text,
  override_at timestamptz,
  governance_flags jsonb DEFAULT '{}'::jsonb,
  correlation_id text,
  source_module text,
  source_table text,
  branch_id integer,
  division_id integer,
  source_schema text,
  posted_at timestamp,
  voided_at timestamp,
  void_entry_id integer,
  entry_status text NOT NULL DEFAULT 'POSTED'::text,
  void_reason text,
  voided_by text,
  ledger_source_type text,
  ledger_source_id text,
  checksum_hash text,
  previous_entry_id integer,
  is_voided boolean NOT NULL DEFAULT false,
  is_reversed boolean NOT NULL DEFAULT false,
  payment_method text,
  payment_provider text,
  payment_type text,
  source_payment_id bigint,
  bank_account_id text,
  provider_reference text,
  provider_order_id text,
  merchant_trade_no text,
  provider_trade_no text,
  source_event_id text
);

CREATE TABLE IF NOT EXISTS public.accounting_entry_lines (
  id serial PRIMARY KEY,
  entry_id integer NOT NULL,
  account_id integer NOT NULL,
  description text,
  debit numeric NOT NULL DEFAULT '0'::numeric,
  credit numeric NOT NULL DEFAULT '0'::numeric,
  company_id integer,
  branch_id integer,
  division_id integer,
  source_module text,
  source_table text,
  source_id integer
);

CREATE TABLE IF NOT EXISTS public.financial_periods (
  id serial PRIMARY KEY,
  company_id integer NOT NULL,
  month integer NOT NULL,
  year integer NOT NULL,
  is_closed boolean NOT NULL DEFAULT false,
  override_allowed boolean NOT NULL DEFAULT false,
  closed_at timestamp,
  closed_by text,
  created_at timestamp NOT NULL DEFAULT now(),
  period_close_signature text,
  close_reason text,
  period_status text
);

CREATE TABLE IF NOT EXISTS public.accounting_period_locks (
  id serial PRIMARY KEY,
  company_id integer NOT NULL DEFAULT 0,
  year integer NOT NULL,
  month integer NOT NULL,
  status text NOT NULL DEFAULT 'locked'::text,
  locked_at timestamptz NOT NULL DEFAULT now(),
  locked_by_user_id integer,
  notes text
);

CREATE TABLE IF NOT EXISTS public.financial_closings (
  id serial PRIMARY KEY,
  company_id integer NOT NULL,
  period text NOT NULL,
  status text NOT NULL DEFAULT 'OPEN'::text,
  net_income numeric,
  closing_entry_id integer,
  closed_at timestamp,
  closed_by text,
  reopened_at timestamp,
  reopened_by text,
  notes text,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.gl_tax_lines (
  id serial PRIMARY KEY,
  company_id integer NOT NULL,
  accounting_entry_id integer,
  tax_type text NOT NULL,
  rate numeric NOT NULL DEFAULT 0,
  base_amount numeric NOT NULL DEFAULT 0,
  tax_amount numeric NOT NULL DEFAULT 0,
  direction text NOT NULL DEFAULT 'output'::text,
  period text,
  entity_type text,
  entity_id text,
  taxpayer_npwp text,
  taxpayer_name text,
  is_reported boolean NOT NULL DEFAULT false,
  reported_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.bank_mutations (
  id serial PRIMARY KEY,
  bank_account_id text,
  transaction_date date NOT NULL,
  description text NOT NULL DEFAULT ''::text,
  credit_amount numeric NOT NULL DEFAULT '0'::numeric,
  debit_amount numeric NOT NULL DEFAULT '0'::numeric,
  amount numeric NOT NULL,
  direction text NOT NULL,
  mutation_key text NOT NULL,
  normalized_description text NOT NULL DEFAULT ''::text,
  provider_name text,
  provider_order_id text,
  raw_payload jsonb,
  status text NOT NULL DEFAULT 'unmatched'::text,
  matched_payment_id integer,
  matched_order_id integer,
  uploaded_proof_url text,
  site_id integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  company_id integer,
  owner_app text,
  owner_company_id integer,
  owner_tenant_id integer,
  source_app text,
  source_module text,
  source_table text,
  source_id integer,
  approved_by_app text,
  approved_by_role text,
  accounting_posted boolean NOT NULL DEFAULT false,
  journal_id text,
  import_batch_id integer,
  import_row_id integer,
  source text,
  source_account text,
  reconciliation_status text,
  linked_transaction_type text,
  linked_transaction_id integer,
  journal_entry_id integer,
  sheet_config_id integer,
  expense_category text,
  expense_classification_source text,
  expense_classification_confidence integer,
  expense_suggested_account_type text,
  expense_suggested_account_subtype text,
  expense_classification_notes text,
  expense_detected_vendor text,
  expense_is_internal_transfer boolean DEFAULT false,
  expense_classified_at timestamptz,
  bank_reference text,
  canonical_key text,
  approved_at timestamptz,
  approved_by text,
  posted_by text,
  posted_at timestamptz,
  suspected_duplicate boolean NOT NULL DEFAULT false,
  recon_config_code text,
  source_classification text NOT NULL DEFAULT 'unknown'::text,
  matching_type text,
  matching_group_id integer,
  review_reason text,
  review_code text,
  proof_ocr_status text NOT NULL DEFAULT 'not_started'::text,
  proof_ocr_result jsonb,
  proof_ocr_error text,
  proof_ocr_completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS sport_center.bank_mutations (
  id serial PRIMARY KEY,
  company_id integer,
  bank_account_id text,
  transaction_date text NOT NULL,
  description text NOT NULL,
  credit_amount numeric DEFAULT 0,
  debit_amount numeric DEFAULT 0,
  amount numeric NOT NULL,
  direction text NOT NULL,
  mutation_key text NOT NULL,
  normalized_description text,
  provider_name text,
  provider_order_id text,
  raw_payload jsonb,
  status sport_center.bank_mutation_status NOT NULL DEFAULT 'unmatched'::sport_center.bank_mutation_status,
  matched_payment_id integer,
  matched_order_id integer,
  uploaded_proof_url text,
  transaction_type text,
  tax_type text,
  tax_period text,
  tax_payment_reference text,
  accounting_posted boolean NOT NULL DEFAULT false,
  journal_id text,
  approved_by text,
  approved_at timestamptz,
  rejected_by text,
  rejected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  provider_detection_source text,
  source text,
  source_classification text,
  import_batch_id text,
  source_app text,
  source_module text,
  source_table text,
  source_id text,
  provenance jsonb,
  uat_marker text,
  canonical_key text
);

CREATE TABLE IF NOT EXISTS sport_center.bank_journal_entries (
  id serial PRIMARY KEY,
  company_id integer,
  journal_id text NOT NULL,
  mutation_id integer NOT NULL,
  direction text NOT NULL,
  amount numeric NOT NULL,
  debit_account_code text NOT NULL,
  debit_account_name text NOT NULL,
  credit_account_code text NOT NULL,
  credit_account_name text NOT NULL,
  memo text,
  candidate_type text,
  candidate_id integer,
  posted_at timestamptz NOT NULL DEFAULT now(),
  posted_by text
);

CREATE TABLE IF NOT EXISTS sport_center.bank_reconciliation_closing (
  id serial PRIMARY KEY,
  company_id integer,
  bank_account_id text,
  period_year integer NOT NULL,
  period_month integer NOT NULL,
  opening_balance numeric NOT NULL DEFAULT 0,
  total_in numeric NOT NULL DEFAULT 0,
  total_out numeric NOT NULL DEFAULT 0,
  system_ending_balance numeric NOT NULL DEFAULT 0,
  statement_ending_balance numeric NOT NULL DEFAULT 0,
  difference numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'unreconciled'::text,
  closed_by text,
  closed_at timestamptz,
  reopened_by text,
  reopened_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sport_center.accounting_period_locks (
  id bigserial PRIMARY KEY,
  period_start date,
  period_end date,
  reason text,
  locked_by text,
  locked_at timestamptz DEFAULT now(),
  unlocked_by text,
  unlocked_at timestamptz,
  is_locked boolean
);


CREATE TABLE IF NOT EXISTS sport_center.bank_reconciliation_matches (
 id serial PRIMARY KEY,mutation_id integer NOT NULL,candidate_type sport_center.recon_candidate_type NOT NULL,
 candidate_id integer NOT NULL,match_score integer NOT NULL DEFAULT 0,match_reason text,
 amount_match boolean NOT NULL DEFAULT false,date_match boolean NOT NULL DEFAULT false,
 name_match boolean NOT NULL DEFAULT false,order_id_match boolean NOT NULL DEFAULT false,
 proof_match boolean NOT NULL DEFAULT false,status_valid_match boolean NOT NULL DEFAULT false,
 tolerance_used boolean NOT NULL DEFAULT false,note text,
 status sport_center.recon_match_status NOT NULL DEFAULT 'candidate',created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sport_center.accounting_journals (
 id serial PRIMARY KEY,booking_id integer REFERENCES sport_center.sport_bookings(id),
 payment_id integer REFERENCES sport_center.sport_payments(id),company_id integer,order_number text NOT NULL,
 journal_type text NOT NULL,status text NOT NULL DEFAULT 'posted',debit_account text NOT NULL DEFAULT 'Kas/Bank',
 debit_amount numeric NOT NULL,credit_revenue_account text NOT NULL DEFAULT 'Pendapatan Sport Center',
 credit_revenue_amount numeric NOT NULL,credit_ppn_account text NOT NULL DEFAULT 'PPN Keluaran',
 credit_ppn_amount numeric NOT NULL DEFAULT 0,journal_date text NOT NULL,is_reversal boolean NOT NULL DEFAULT false,
 reversal_of_id integer REFERENCES sport_center.accounting_journals(id),notes text,
 source_schema text,source_table text,source_id text,correlation_id text,created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(status IN ('draft','approved','posted','voided','reversed')),
 CHECK(debit_amount>=0 AND credit_revenue_amount>=0 AND credit_ppn_amount>=0),
 CHECK(debit_amount=credit_revenue_amount+credit_ppn_amount)
);
CREATE TABLE IF NOT EXISTS sport_center.accounting_journal_lines (
 id serial PRIMARY KEY,journal_id integer NOT NULL REFERENCES sport_center.accounting_journals(id),
 line_type text NOT NULL,account_code text NOT NULL,account_name text NOT NULL,amount numeric NOT NULL,
 description text,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sport_center.tax_transactions (
 id serial PRIMARY KEY,reference_type text NOT NULL,reference_id integer NOT NULL,reference_number text NOT NULL,
 tax_code text NOT NULL,tax_rate numeric NOT NULL,dpp numeric NOT NULL,tax_amount numeric NOT NULL,
 transaction_date text NOT NULL,status text NOT NULL DEFAULT 'posted',transaction_type text NOT NULL DEFAULT 'original',
 reversal_of_id integer,dpp_nilai_lain numeric,grand_total numeric,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sport_center.bank_account_balances (
 id serial PRIMARY KEY,bank_account_id text NOT NULL,company_id integer,
 opening_balance numeric NOT NULL DEFAULT 0,current_balance numeric NOT NULL DEFAULT 0,
 last_reconciled_balance numeric DEFAULT 0,updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT bank_account_balances_account_company_unique UNIQUE(bank_account_id,company_id)
);
ALTER TABLE sport_center.bank_account_balances ENABLE ROW LEVEL SECURITY;
CREATE POLICY sport_center_app_backend ON sport_center.bank_account_balances
 FOR ALL TO sport_center_app USING(true) WITH CHECK(true);
CREATE TABLE IF NOT EXISTS public.fleet_ledger_entries (
 id bigserial PRIMARY KEY,company_id integer,ledger_date date,period text,source_type text,source_id integer,
 source_ref text,account_id integer,account_code text,account_name text,account_type text,
 debit numeric,credit numeric,description text,created_by text
);
ALTER TABLE public.sport_refunds ADD CONSTRAINT test_refund_public_booking_fk FOREIGN KEY(booking_id) REFERENCES public.sport_bookings(id);
ALTER TABLE public.sport_refunds ADD CONSTRAINT test_refund_public_payment_fk FOREIGN KEY(payment_id) REFERENCES public.sport_payments(id);
ALTER TABLE public.sport_payments ADD CONSTRAINT test_payment_public_booking_fk FOREIGN KEY(booking_id) REFERENCES public.sport_bookings(id);
ALTER TABLE public.accounting_entries ADD CONSTRAINT test_entry_journal_fk FOREIGN KEY(journal_id) REFERENCES public.accounting_journals(id);
ALTER TABLE public.accounting_entry_lines ADD CONSTRAINT test_line_entry_fk FOREIGN KEY(entry_id) REFERENCES public.accounting_entries(id);
ALTER TABLE public.accounting_entry_lines ADD CONSTRAINT test_line_coa_fk FOREIGN KEY(account_id) REFERENCES public.chart_of_accounts(id);
ALTER TABLE sport_center.bank_journal_entries ADD CONSTRAINT test_bank_journal_mutation_fk FOREIGN KEY(mutation_id) REFERENCES sport_center.bank_mutations(id);
CREATE UNIQUE INDEX test_refund_number_unique ON public.sport_refunds(refund_number);
CREATE UNIQUE INDEX test_public_booking_number_unique ON public.sport_bookings(booking_number);
CREATE UNIQUE INDEX test_public_payment_number_unique ON public.sport_payments(payment_number);
CREATE UNIQUE INDEX test_public_source_payment_unique ON public.sport_payments(source_payment_id) WHERE source_payment_id IS NOT NULL;
CREATE UNIQUE INDEX test_bank_journal_id_unique ON sport_center.bank_journal_entries(journal_id);



CREATE UNIQUE INDEX accounting_entries_entry_number_unique ON public.accounting_entries USING btree (entry_number);

CREATE UNIQUE INDEX accounting_entries_company_source_ref_uniq ON public.accounting_entries USING btree (company_id, source, ref) WHERE (status = ANY (ARRAY['posted'::accounting_entry_status, 'pending_approval'::accounting_entry_status, 'approved'::accounting_entry_status]));

CREATE UNIQUE INDEX accounting_entries_company_source_source_id_uniq ON public.accounting_entries USING btree (company_id, source, source_id) WHERE ((source IS NOT NULL) AND (source_id IS NOT NULL) AND (source <> 'manual'::accounting_entry_source));

CREATE UNIQUE INDEX uq_public_accounting_entries_source_payment_id ON public.accounting_entries USING btree (source_payment_id) WHERE (source_payment_id IS NOT NULL);

CREATE UNIQUE INDEX uq_public_accounting_entries_sc_payment_correlation ON public.accounting_entries USING btree (correlation_id) WHERE ((source = 'sport_center_payment'::accounting_entry_source) AND (correlation_id IS NOT NULL));

CREATE UNIQUE INDEX accounting_entries_canonical_event_uniq ON public.accounting_entries USING btree (company_id, source, source_event_id) WHERE ((source = 'sport_center_payment'::accounting_entry_source) AND (source_event_id IS NOT NULL));

CREATE OR REPLACE FUNCTION public.ae_immutability_fn()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    DECLARE
      v_is_closed BOOLEAN;
      v_override  BOOLEAN;
    BEGIN
      -- Izinkan repair/cancellation: posted → draft dengan cancel_reason + cancelled_at
      -- Konsisten dengan fn_block_posted_entry_update (financeGovernanceMigration).
      IF OLD.status = 'posted' AND NEW.status = 'draft'
         AND NEW.cancel_reason IS NOT NULL AND NEW.cancelled_at IS NOT NULL THEN
        RETURN NEW;
      END IF;

      -- Jika status berubah dari 'posted' ke bukan 'voided' → BLOK
      IF OLD.status = 'posted' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status <> 'voided' THEN
        RAISE EXCEPTION
          'LEDGER IMMUTABILITY VIOLATION [UPDATE]: Entry #% status=posted TIDAK BISA diubah ke "%" — '
          'hanya perubahan ke "voided" (via reversal) yang diizinkan. '
          'Untuk membatalkan, gunakan voidApprovedJournal() atau POST /api/accounting/payments/:id/void.',
          OLD.id, NEW.status;
      END IF;

      -- Jika data finansial diubah pada entry posted → BLOK
      IF OLD.status = 'posted' AND (
        NEW.total_debit IS DISTINCT FROM OLD.total_debit OR
        NEW.total_credit IS DISTINCT FROM OLD.total_credit OR
        NEW.journal_id IS DISTINCT FROM OLD.journal_id OR
        NEW.date IS DISTINCT FROM OLD.date OR
        NEW.source IS DISTINCT FROM OLD.source OR
        NEW.source_id IS DISTINCT FROM OLD.source_id
      ) THEN
        RAISE EXCEPTION
          'LEDGER IMMUTABILITY VIOLATION [UPDATE]: Financial fields pada posted entry #% TIDAK BISA diubah. '
          'total_debit, total_credit, journal_id, date, source, source_id bersifat IMMUTABLE setelah di-post. '
          'Buat reversal entry untuk koreksi.',
          OLD.id;
      END IF;

      -- ── P0 hardening: draft→posted transition juga wajib lolos period lock ──
      -- postEntry() insert entry sebagai 'draft' dulu baru UPDATE ke 'posted'
      -- (untuk satisfy trg_block_lines_mutation). ae_period_lock_insert_guard
      -- hanya menangkap INSERT langsung dengan status='posted'; transisi
      -- draft→posted lewat UPDATE harus dicek di sini juga.
      IF OLD.status = 'draft' AND NEW.status = 'posted'
         AND NEW.company_id IS NOT NULL AND NEW.date IS NOT NULL
         AND NEW.source NOT IN ('closing_entry', 'reversal', 'bank_reconciliation_void')
      THEN
        SELECT is_closed, override_allowed INTO v_is_closed, v_override
        FROM financial_periods
        WHERE company_id = NEW.company_id
          AND year  = EXTRACT(YEAR  FROM NEW.date)::INT
          AND month = EXTRACT(MONTH FROM NEW.date)::INT
        LIMIT 1;

        IF v_is_closed AND NOT COALESCE(v_override, FALSE) THEN
          RAISE EXCEPTION
            'LEDGER PERIOD LOCK VIOLATION [UPDATE draft→posted]: Entry #% tidak bisa diposting ke '
            'periode %-% yang sudah DITUTUP (company_id=%, source=%).',
            OLD.id, EXTRACT(YEAR FROM NEW.date), EXTRACT(MONTH FROM NEW.date), NEW.company_id, NEW.source;
        END IF;
      END IF;

      -- ── P2 hardening: tag/audit metadata columns immutable setelah di-set ────
      -- Sebelumnya kolom ini (ledger_source_type, ledger_source_id, checksum_hash,
      -- previous_entry_id) BOLEH diubah kapan saja karena dianggap "metadata".
      -- Ini adalah celah: seseorang bisa re-tag source sebuah entry posted tanpa
      -- jejak audit. Pola pakai yang sah (tagJournalEntry/checksum computation)
      -- selalu men-set dari NULL → nilai, sesaat setelah INSERT selesai. Maka:
      -- set pertama (OLD IS NULL) tetap diizinkan, tapi begitu terisi, TIDAK
      -- BISA diubah lagi oleh siapapun/apapun.
      IF OLD.ledger_source_type IS NOT NULL AND NEW.ledger_source_type IS DISTINCT FROM OLD.ledger_source_type THEN
        RAISE EXCEPTION 'LEDGER IMMUTABILITY VIOLATION [UPDATE]: ledger_source_type entry #% sudah di-set ("%") dan TIDAK BISA diubah lagi ke "%".',
          OLD.id, OLD.ledger_source_type, NEW.ledger_source_type;
      END IF;
      IF OLD.ledger_source_id IS NOT NULL AND NEW.ledger_source_id IS DISTINCT FROM OLD.ledger_source_id THEN
        RAISE EXCEPTION 'LEDGER IMMUTABILITY VIOLATION [UPDATE]: ledger_source_id entry #% sudah di-set dan TIDAK BISA diubah lagi.', OLD.id;
      END IF;
      IF OLD.checksum_hash IS NOT NULL AND NEW.checksum_hash IS DISTINCT FROM OLD.checksum_hash THEN
        RAISE EXCEPTION 'LEDGER IMMUTABILITY VIOLATION [UPDATE]: checksum_hash entry #% sudah di-set dan TIDAK BISA diubah lagi.', OLD.id;
      END IF;
      IF OLD.previous_entry_id IS NOT NULL AND NEW.previous_entry_id IS DISTINCT FROM OLD.previous_entry_id THEN
        RAISE EXCEPTION 'LEDGER IMMUTABILITY VIOLATION [UPDATE]: previous_entry_id entry #% sudah di-set dan TIDAK BISA diubah lagi.', OLD.id;
      END IF;

      RETURN NEW;
    END;
    $function$
;

CREATE OR REPLACE FUNCTION public.ae_insert_guard_fn()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    BEGIN
      -- Block completely anonymous inserts (no source at all)
      IF NEW.source IS NULL THEN
        RAISE EXCEPTION
          'LEDGER GUARD VIOLATION [INSERT]: accounting_entries.source WAJIB diisi. '
          'Gunakan ledgerGuard.createJournal() atau postEntry() melalui application layer. '
          'Direct SQL insert ke accounting_entries TIDAK DIIZINKAN.';
      END IF;
      -- Warn jika tidak ada actor (created_by_id)
      -- NOTE: NEW.source::text dipakai (bukan enum compare langsung) karena
      -- 'system_boot' BUKAN label valid di enum accounting_entry_source —
      -- compare langsung ke enum akan RAISE ERROR "invalid input value for enum"
      -- untuk SEMUA insert (bukan cuma warning) begitu trigger ini aktif.
      IF NEW.created_by_id IS NULL AND NEW.source::text NOT IN ('manual', 'system_boot', 'closing_entry') THEN
        RAISE WARNING
          'LEDGER GUARD WARNING [INSERT]: accounting_entries #% tidak memiliki created_by_id (source=%). '
          'Semua journal non-manual HARUS memiliki actor yang jelas.',
          NEW.id, NEW.source;
      END IF;
      RETURN NEW;
    END;
    $function$
;

CREATE OR REPLACE FUNCTION public.ae_period_lock_insert_guard_fn()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    DECLARE
      v_is_closed BOOLEAN;
      v_override  BOOLEAN;
    BEGIN
      IF NEW.status = 'posted'
         AND NEW.company_id IS NOT NULL
         AND NEW.date IS NOT NULL
         AND NEW.source NOT IN ('closing_entry', 'reversal', 'bank_reconciliation_void')
      THEN
        SELECT is_closed, override_allowed INTO v_is_closed, v_override
        FROM financial_periods
        WHERE company_id = NEW.company_id
          AND year  = EXTRACT(YEAR  FROM NEW.date)::INT
          AND month = EXTRACT(MONTH FROM NEW.date)::INT
        LIMIT 1;

        IF v_is_closed AND NOT COALESCE(v_override, FALSE) THEN
          RAISE EXCEPTION
            'LEDGER PERIOD LOCK VIOLATION [INSERT]: accounting_entries tidak bisa di-insert '
            'dengan status=posted ke periode %-% yang sudah DITUTUP (company_id=%, source=%). '
            'Buat reversal/adjustment di periode terbuka, atau set override_allowed=true pada '
            'financial_periods jika koreksi ini benar-benar disengaja.',
            EXTRACT(YEAR FROM NEW.date), EXTRACT(MONTH FROM NEW.date), NEW.company_id, NEW.source;
        END IF;
      END IF;
      RETURN NEW;
    END;
    $function$
;

CREATE OR REPLACE FUNCTION public.check_period_locked()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    DECLARE
      v_month          INTEGER;
      v_year           INTEGER;
      v_company_id     INTEGER;
      v_is_closed      BOOLEAN;
      v_override       BOOLEAN;
    BEGIN
      -- Ambil company_id dan tanggal dari baris baru
      v_company_id := NEW.company_id;

      -- Kolom date bisa bertipe DATE atau TIMESTAMP; cast aman ke DATE dulu
      v_month := EXTRACT(MONTH FROM NEW.date::DATE)::INTEGER;
      v_year  := EXTRACT(YEAR  FROM NEW.date::DATE)::INTEGER;

      -- Skip jika company_id NULL (data lama tanpa company)
      IF v_company_id IS NULL THEN
        RETURN NEW;
      END IF;

      -- Cek apakah periode terkunci
      SELECT is_closed, override_allowed
        INTO v_is_closed, v_override
        FROM financial_periods
       WHERE company_id = v_company_id
         AND month      = v_month
         AND year       = v_year
       LIMIT 1;

      -- Tidak ada row di financial_periods → periode belum didefinisikan → boleh
      IF NOT FOUND THEN
        RETURN NEW;
      END IF;

      -- Periode ditutup dan tidak ada override → BLOK
      IF v_is_closed AND NOT COALESCE(v_override, FALSE) THEN
        RAISE EXCEPTION 'PERIOD_LOCKED: Periode %/% untuk company_id % sudah ditutup dan tidak dapat diubah.',
          v_month, v_year, v_company_id
          USING ERRCODE = 'P0001';
      END IF;

      RETURN NEW;
    END;
    $function$
;

CREATE OR REPLACE FUNCTION public.fn_block_posted_entry_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    BEGIN
      IF OLD.status = 'posted' THEN
        IF NEW.status = 'draft' AND NEW.cancel_reason IS NOT NULL AND NEW.cancelled_at IS NOT NULL THEN
          RETURN NEW;
        END IF;
        IF NEW.status = 'voided'
           AND NEW.void_entry_id IS NOT NULL
           AND NEW.total_debit  IS NOT DISTINCT FROM OLD.total_debit
           AND NEW.total_credit IS NOT DISTINCT FROM OLD.total_credit
           AND NEW.journal_id   IS NOT DISTINCT FROM OLD.journal_id
           AND NEW.date         IS NOT DISTINCT FROM OLD.date
           AND NEW.source       IS NOT DISTINCT FROM OLD.source
           AND NEW.source_id    IS NOT DISTINCT FROM OLD.source_id
        THEN
          RETURN NEW;
        END IF;
        IF NEW.status IS NOT DISTINCT FROM OLD.status
          AND NEW.total_debit  IS NOT DISTINCT FROM OLD.total_debit
          AND NEW.total_credit IS NOT DISTINCT FROM OLD.total_credit
          AND NEW.journal_id   IS NOT DISTINCT FROM OLD.journal_id
          AND NEW.date         IS NOT DISTINCT FROM OLD.date
          AND NEW.source       IS NOT DISTINCT FROM OLD.source
          AND NEW.source_id    IS NOT DISTINCT FROM OLD.source_id
        THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'IMMUTABILITY_VIOLATION: Cannot modify a posted journal entry (id=%). Posted entries are immutable. Use a reversal entry.', OLD.id;
      END IF;
      RETURN NEW;
    END;
    $function$
;

CREATE OR REPLACE FUNCTION public.fn_block_posted_lines_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    DECLARE
      entry_status TEXT;
    BEGIN
      SELECT status INTO entry_status
      FROM accounting_entries
      WHERE id = COALESCE(NEW.entry_id, OLD.entry_id);

      IF entry_status = 'posted' THEN
        RAISE EXCEPTION 'IMMUTABILITY_VIOLATION: Cannot mutate lines of a posted journal entry. Use reversal.';
      END IF;
      RETURN COALESCE(NEW, OLD);
    END;
    $function$
;

CREATE OR REPLACE FUNCTION public.fn_block_unreviewed_correction_post()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
  if old.status::text = 'draft'
     and new.status::text in ('approved','posted','pending_approval')
     and coalesce(old.governance_flags->>'finance_review_required','false')='true'
  then
    raise exception
      'FINANCE_REVIEW_REQUIRED: entry % has unresolved tax/document validation and cannot be approved or posted',
      old.entry_number using errcode='P0001';
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_ledger_period_lock()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    DECLARE
      v_month      INTEGER;
      v_year       INTEGER;
      v_is_closed  BOOLEAN;
      v_override   BOOLEAN;
    BEGIN
      IF NEW.source_type = 'closing_entry' THEN
        RETURN NEW;
      END IF;

      v_month := EXTRACT(MONTH FROM NEW.ledger_date)::INTEGER;
      v_year  := EXTRACT(YEAR  FROM NEW.ledger_date)::INTEGER;

      SELECT is_closed, override_allowed
        INTO v_is_closed, v_override
        FROM financial_periods
       WHERE company_id = NEW.company_id
         AND month      = v_month
         AND year       = v_year
       LIMIT 1;

      IF NOT FOUND THEN
        RETURN NEW;
      END IF;

      IF v_is_closed AND NOT COALESCE(v_override, FALSE) THEN
        RAISE EXCEPTION 'PERIOD_LOCKED: Ledger periode %/% untuk company_id % sudah ditutup.',
          v_month, v_year, NEW.company_id
          USING ERRCODE = 'P0001';
      END IF;

      RETURN NEW;
    END;
    $function$
;

CREATE OR REPLACE FUNCTION public.fn_sync_entry_line_to_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    DECLARE
      v_company_id  INTEGER;
      v_date        DATE;
      v_period      TEXT;
      v_source_type TEXT;
      v_source_id   INTEGER;
      v_entry_num   TEXT;
      v_created_by  TEXT;
      v_code        TEXT;
      v_name        TEXT;
      v_type        TEXT;
    BEGIN
      -- ambil data dari accounting_entries
      SELECT
        ae.company_id, ae.date, to_char(ae.date, 'YYYY-MM'),
        ae.source::text, ae.source_id, ae.entry_number, ae.created_by_id
      INTO
        v_company_id, v_date, v_period,
        v_source_type, v_source_id, v_entry_num, v_created_by
      FROM accounting_entries ae
      WHERE ae.id = NEW.entry_id;

      IF NOT FOUND THEN RETURN NEW; END IF;

      -- ambil data COA
      SELECT code, name, type::text
      INTO v_code, v_name, v_type
      FROM chart_of_accounts
      WHERE id = NEW.account_id;

      IF NOT FOUND THEN RETURN NEW; END IF;

      BEGIN
        INSERT INTO fleet_ledger_entries (
          company_id, ledger_date, period,
          source_type, source_id, source_ref,
          account_id, account_code, account_name, account_type,
          debit, credit, description, created_by
        ) VALUES (
          v_company_id, v_date, v_period,
          v_source_type, v_source_id, v_entry_num,
          NEW.account_id, v_code, v_name, v_type,
          COALESCE(NEW.debit,  0),
          COALESCE(NEW.credit, 0),
          NEW.description,
          v_created_by
        );
      EXCEPTION WHEN OTHERS THEN
        -- Period lock atau error lain: catat di log, jangan abort transaksi utama
        RAISE WARNING '[fn_sync_entry_line_to_ledger] INSERT gagal (entry_id=%, account_id=%): %',
          NEW.entry_id, NEW.account_id, SQLERRM;
      END;

      RETURN NEW;
    END;
    $function$
;

CREATE OR REPLACE FUNCTION public.fn_validate_entry_company_id()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
DECLARE
  v_journal_company_id integer;
BEGIN
  IF NEW.journal_id IS NULL OR NEW.company_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT company_id INTO v_journal_company_id
  FROM accounting_journals WHERE id = NEW.journal_id;

  IF v_journal_company_id IS NOT NULL AND v_journal_company_id != NEW.company_id THEN
    RAISE EXCEPTION 'accounting_entries.company_id (%) tidak cocok dengan accounting_journals.company_id (%) untuk journal_id %',
      NEW.company_id, v_journal_company_id, NEW.journal_id;
  END IF;

  RETURN NEW;
END;
$function$
;


CREATE TRIGGER test_ae_immutability BEFORE UPDATE ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION public.ae_immutability_fn();
CREATE TRIGGER test_ae_insert_guard BEFORE INSERT ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION public.ae_insert_guard_fn();
CREATE TRIGGER test_ae_period_lock BEFORE INSERT ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION public.ae_period_lock_insert_guard_fn();
CREATE TRIGGER test_ae_period_check BEFORE INSERT OR UPDATE OF date,company_id ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION public.check_period_locked();
CREATE TRIGGER test_ae_posted_update BEFORE UPDATE ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION public.fn_block_posted_entry_update();
CREATE TRIGGER test_ae_unreviewed_post BEFORE UPDATE OF status ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION public.fn_block_unreviewed_correction_post();
CREATE TRIGGER test_ae_company BEFORE INSERT OR UPDATE OF company_id,journal_id ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION public.fn_validate_entry_company_id();
CREATE TRIGGER test_ae_lines_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION public.fn_block_posted_lines_mutation();
CREATE TRIGGER test_ae_lines_ledger AFTER INSERT ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION public.fn_sync_entry_line_to_ledger();
CREATE TRIGGER test_fleet_period_lock BEFORE INSERT ON public.fleet_ledger_entries FOR EACH ROW EXECUTE FUNCTION public.fn_ledger_period_lock();
INSERT INTO public.chart_of_accounts(id,code,name,type,company_id,is_active,is_postable) VALUES
 (950001,'1-1023-CST','TEST OUTGOING BANK','asset',5,true,true),
 (950002,'1-1024-CST','TEST PAYMENT CLEARING','asset',5,true,true),
 (950003,'1-1110-CST','TEST OUTGOING REFUND CLEARING','asset',5,true,true),
 (950004,'4-1001-CST','TEST BOOKING REVENUE','income',5,true,true),
 (950005,'2-1091-CST','TEST OUTPUT VAT','liability',5,true,true);
INSERT INTO public.accounting_journals(id,code,name,type,company_id,is_active) VALUES
 (951001,'GEN-CST','TEST GENERAL JOURNAL','general',5,true),
 (951002,'BNK-CST','TEST BANK JOURNAL','bank',5,true);
INSERT INTO public.company_bank_accounts(id,company_id,name,account_type,bank_name,account_number,currency,coa_id,is_active)
 VALUES(952001,5,'TEST REFUND BANK','bank','TEST BANK','TEST-ACCOUNT','IDR',950001,true);
-- Match the existing PROD RLS boundary before any refund migration.
-- In particular, no backend policy exists yet on public.sport_refunds,
-- public bank evidence, period tables, or the fleet ledger projection.
ALTER TABLE public.accounting_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_entry_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_journals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_period_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bank_mutations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chart_of_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_closings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fleet_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gl_tax_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sport_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sport_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sport_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.accounting_journal_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.accounting_journals ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.accounting_period_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.bank_journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.bank_mutations ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.bank_reconciliation_matches ENABLE ROW LEVEL SECURITY;
CREATE POLICY sport_center_app_backend ON sport_center.bank_reconciliation_matches
 FOR ALL TO sport_center_app USING(true) WITH CHECK(true);
ALTER TABLE sport_center.bank_reconciliation_closing ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.sport_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.tax_transactions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sport_center_app_backend ON sport_center.accounting_journal_lines;
CREATE POLICY sport_center_app_backend ON sport_center.accounting_journal_lines FOR ALL TO sport_center_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_backend ON sport_center.bank_reconciliation_closing;
CREATE POLICY sport_center_app_backend ON sport_center.bank_reconciliation_closing FOR ALL TO sport_center_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS deny_direct_anon_access ON public.accounting_entries;
CREATE POLICY deny_direct_anon_access ON public.accounting_entries FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS deny_direct_anon_access ON public.accounting_entry_lines;
CREATE POLICY deny_direct_anon_access ON public.accounting_entry_lines FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS deny_direct_anon_access ON public.accounting_journals;
CREATE POLICY deny_direct_anon_access ON public.accounting_journals FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS deny_direct_anon_access ON public.chart_of_accounts;
CREATE POLICY deny_direct_anon_access ON public.chart_of_accounts FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS sport_center_app_backend ON sport_center.bank_mutations;
CREATE POLICY sport_center_app_backend ON sport_center.bank_mutations FOR ALL TO sport_center_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_backend ON sport_center.accounting_journals;
CREATE POLICY sport_center_app_backend ON sport_center.accounting_journals FOR ALL TO sport_center_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_backend ON sport_center.sport_payments;
CREATE POLICY sport_center_app_backend ON sport_center.sport_payments FOR ALL TO sport_center_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_backend ON sport_center.accounting_period_locks;
CREATE POLICY sport_center_app_backend ON sport_center.accounting_period_locks FOR ALL TO sport_center_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_backend ON sport_center.tax_transactions;
CREATE POLICY sport_center_app_backend ON sport_center.tax_transactions FOR ALL TO sport_center_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_backend ON sport_center.bank_journal_entries;
CREATE POLICY sport_center_app_backend ON sport_center.bank_journal_entries FOR ALL TO sport_center_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_read_active_companies ON public.companies;
CREATE POLICY sport_center_app_read_active_companies ON public.companies FOR SELECT TO sport_center_app USING ((is_active = true));
DROP POLICY IF EXISTS deny_all_until_explicit_policy ON public.gl_tax_lines;
CREATE POLICY deny_all_until_explicit_policy ON public.gl_tax_lines FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS sport_center_app_select ON public.sport_bookings;
CREATE POLICY sport_center_app_select ON public.sport_bookings FOR SELECT TO sport_center_app USING (true);
DROP POLICY IF EXISTS sport_center_app_insert ON public.sport_bookings;
CREATE POLICY sport_center_app_insert ON public.sport_bookings FOR INSERT TO sport_center_app WITH CHECK (true);
DROP POLICY IF EXISTS deny_all_until_explicit_policy ON public.company_bank_accounts;
CREATE POLICY deny_all_until_explicit_policy ON public.company_bank_accounts FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS deny_all_until_explicit_policy ON public.sport_payments;
CREATE POLICY deny_all_until_explicit_policy ON public.sport_payments FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS deny_all_until_explicit_policy ON public.bank_mutations;
CREATE POLICY deny_all_until_explicit_policy ON public.bank_mutations FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS deny_all_until_explicit_policy ON public.accounting_period_locks;
CREATE POLICY deny_all_until_explicit_policy ON public.accounting_period_locks FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS deny_all_until_explicit_policy ON public.sport_bookings;
CREATE POLICY deny_all_until_explicit_policy ON public.sport_bookings FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS deny_all_until_explicit_policy ON public.financial_closings;
CREATE POLICY deny_all_until_explicit_policy ON public.financial_closings FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS deny_all_until_explicit_policy ON public.financial_periods;
CREATE POLICY deny_all_until_explicit_policy ON public.financial_periods FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS deny_all_until_explicit_policy ON public.sport_refunds;
CREATE POLICY deny_all_until_explicit_policy ON public.sport_refunds FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS deny_all_until_explicit_policy ON public.fleet_ledger_entries;
CREATE POLICY deny_all_until_explicit_policy ON public.fleet_ledger_entries FOR ALL TO anon,authenticated USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS sport_center_app_update ON public.sport_bookings;
CREATE POLICY sport_center_app_update ON public.sport_bookings FOR UPDATE TO sport_center_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_select ON public.sport_payments;
CREATE POLICY sport_center_app_select ON public.sport_payments FOR SELECT TO sport_center_app USING (true);
DROP POLICY IF EXISTS sport_center_app_insert ON public.sport_payments;
CREATE POLICY sport_center_app_insert ON public.sport_payments FOR INSERT TO sport_center_app WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_update ON public.sport_payments;
CREATE POLICY sport_center_app_update ON public.sport_payments FOR UPDATE TO sport_center_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_select ON public.accounting_entries;
CREATE POLICY sport_center_app_select ON public.accounting_entries FOR SELECT TO sport_center_app USING (true);
DROP POLICY IF EXISTS sport_center_app_insert ON public.accounting_entries;
CREATE POLICY sport_center_app_insert ON public.accounting_entries FOR INSERT TO sport_center_app WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_update ON public.accounting_entries;
CREATE POLICY sport_center_app_update ON public.accounting_entries FOR UPDATE TO sport_center_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_select ON public.accounting_entry_lines;
CREATE POLICY sport_center_app_select ON public.accounting_entry_lines FOR SELECT TO sport_center_app USING (true);
DROP POLICY IF EXISTS sport_center_app_insert ON public.accounting_entry_lines;
CREATE POLICY sport_center_app_insert ON public.accounting_entry_lines FOR INSERT TO sport_center_app WITH CHECK (true);
DROP POLICY IF EXISTS sport_center_app_select ON public.accounting_journals;
CREATE POLICY sport_center_app_select ON public.accounting_journals FOR SELECT TO sport_center_app USING (true);
DROP POLICY IF EXISTS sport_center_app_select ON public.chart_of_accounts;
CREATE POLICY sport_center_app_select ON public.chart_of_accounts FOR SELECT TO sport_center_app USING (true);
DROP POLICY IF EXISTS sport_center_app_select ON public.gl_tax_lines;
CREATE POLICY sport_center_app_select ON public.gl_tax_lines FOR SELECT TO sport_center_app USING (true);
DROP POLICY IF EXISTS sport_center_app_insert ON public.gl_tax_lines;
CREATE POLICY sport_center_app_insert ON public.gl_tax_lines FOR INSERT TO sport_center_app WITH CHECK (true);
DROP POLICY IF EXISTS sc_income_cash_account_internal_read ON public.company_bank_accounts;
CREATE POLICY sc_income_cash_account_internal_read ON public.company_bank_accounts FOR SELECT TO sport_center_app USING (((id = 1) AND (company_id = 1) AND (account_type = 'cash'::text)));
GRANT USAGE ON SCHEMA public,sport_center TO sport_center_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO sport_center_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON sport_center.bank_mutations,sport_center.bank_journal_entries,sport_center.bank_account_balances,
 sport_center.bank_reconciliation_matches,sport_center.bank_reconciliation_closing,sport_center.accounting_period_locks,
 sport_center.accounting_journals,sport_center.accounting_journal_lines,sport_center.tax_transactions TO sport_center_app;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public,sport_center TO sport_center_app;



CREATE FUNCTION sport_center.test_seed_refund_original(p_payment_id integer,p_tax_amount numeric DEFAULT 0)
RETURNS integer LANGUAGE plpgsql AS $fixture$
DECLARE
 p record;b record;gb record;v_public_booking integer;v_payment_mirror integer;v_entry integer;v_internal integer;
 v_cash_account integer;v_journal_date date;
BEGIN
 SELECT * INTO STRICT p FROM sport_center.sport_payments WHERE id=p_payment_id AND status='confirmed';
 SELECT * INTO STRICT b FROM sport_center.sport_bookings WHERE id=p.booking_id;
 IF p.amount<=0 OR p_tax_amount<0 OR p_tax_amount>p.amount THEN RAISE EXCEPTION 'INVALID_FIXTURE_MONEY'; END IF;
 v_journal_date:=coalesce(p.paid_at,p.confirmed_at,now())::date;
 FOR gb IN SELECT * FROM sport_center.sport_bookings WHERE (b.group_ref IS NOT NULL AND group_ref=b.group_ref) OR id=b.id ORDER BY id LOOP
  INSERT INTO public.sport_bookings(company_id,booking_number,customer_name,facility_name,booking_date,start_time,end_time,
   duration_hours,status,payment_status,base_amount,discount_amount,total_amount,sc_booking_id)
  VALUES(p.company_id,gb.order_number,'TEST REFUND CUSTOMER','TEST FACILITY',gb.booking_date::date,gb.start_time::time,
   gb.end_time::time,gb.duration_hours,gb.status::text,'paid',gb.total_price,0,gb.total_price,gb.id)
  ON CONFLICT(booking_number) DO NOTHING;
 END LOOP;
 SELECT id INTO STRICT v_public_booking FROM public.sport_bookings WHERE sc_booking_id=b.id;
 INSERT INTO public.sport_payments(company_id,booking_id,payment_number,amount,method,status,paid_at,payment_type,
  source,posting_status,source_payment_id,payment_provider,provider_code)
 VALUES(p.company_id,v_public_booking,'SCPAY-SC-'||p.id,p.amount,coalesce(p.payment_method,'Transfer Bank'),'paid',p.paid_at,
  p.payment_type::text,'SPORT_CENTER_SUPABASE','unposted',p.id,p.payment_provider::text,p.payment_provider::text)
 RETURNING id INTO v_payment_mirror;
 INSERT INTO public.accounting_entries(entry_number,journal_id,date,ref,description,status,entry_status,source,source_id,
  total_debit,total_credit,company_id,correlation_id,source_payment_id,created_by_id)
 VALUES('TEST-SC-PAY-'||p.id,951002,v_journal_date,'SCPAY-SC-'||p.id,'TEST ORIGINAL PAYMENT','draft','DRAFT',
  'sport_center_payment',p.id,p.amount,p.amount,p.company_id,'sc_payment_'||p.id,p.id,'isolated-test-fixture')
 RETURNING id INTO v_entry;
 v_cash_account:=CASE WHEN p.payment_method ILIKE '%qris%' THEN 950002 ELSE 950001 END;
 INSERT INTO public.accounting_entry_lines(entry_id,account_id,description,debit,credit,company_id) VALUES
  (v_entry,v_cash_account,'TEST ORIGINAL CASH',p.amount,0,p.company_id),
  (v_entry,950004,'TEST ORIGINAL REVENUE',0,p.amount-p_tax_amount,p.company_id);
 IF p_tax_amount>0 THEN
  INSERT INTO public.accounting_entry_lines(entry_id,account_id,description,debit,credit,company_id)
   VALUES(v_entry,950005,'TEST ORIGINAL VAT',0,p_tax_amount,p.company_id);
  INSERT INTO public.gl_tax_lines(company_id,accounting_entry_id,tax_type,rate,base_amount,tax_amount,direction,period,entity_type,entity_id)
   VALUES(p.company_id,v_entry,'PPN_OUT',11,p.amount-p_tax_amount,p_tax_amount,'out',to_char(v_journal_date,'YYYY-MM'),'sport_center_payment',p.id::text);
  INSERT INTO sport_center.tax_transactions(reference_type,reference_id,reference_number,tax_code,tax_rate,dpp,tax_amount,
   transaction_date,status,transaction_type,grand_total,dpp_nilai_lain)
   VALUES('sport_center_payment',p.id,'SCPAY-SC-'||p.id,'PPN_OUT',11,p.amount-p_tax_amount,p_tax_amount,v_journal_date::text,
    'posted','original',p.amount,round((p.amount-p_tax_amount)*11/12,2));
 END IF;
 UPDATE public.accounting_entries SET status='posted',entry_status='POSTED' WHERE id=v_entry;
 UPDATE public.sport_payments SET entry_id=v_entry,posting_status='posted' WHERE id=v_payment_mirror;
 INSERT INTO sport_center.accounting_journals(booking_id,payment_id,company_id,order_number,journal_type,status,debit_amount,
  credit_revenue_amount,credit_ppn_amount,journal_date,is_reversal)
 VALUES(b.id,p.id,p.company_id,b.order_number,'payment_confirmed','posted',p.amount,p.amount-p_tax_amount,p_tax_amount,
  v_journal_date::text,false) RETURNING id INTO v_internal;
 INSERT INTO sport_center.accounting_journal_lines(journal_id,line_type,account_code,account_name,amount) VALUES
  (v_internal,'debit','1-1023-CST','TEST ORIGINAL CASH',p.amount),
  (v_internal,'credit','4-1001-CST','TEST ORIGINAL REVENUE',p.amount-p_tax_amount);
 IF p_tax_amount>0 THEN
  INSERT INTO sport_center.accounting_journal_lines(journal_id,line_type,account_code,account_name,amount)
   VALUES(v_internal,'credit','2-1091-CST','TEST ORIGINAL VAT',p_tax_amount);
 END IF;
 RETURN v_entry;
END;
$fixture$;
REVOKE ALL ON FUNCTION sport_center.test_seed_refund_original(integer,numeric) FROM PUBLIC,sport_center_app;
