-- DEV-only refund runtime access for CST-DEV xssrfshdrtdfupgqwfdw.
-- Run after the verified_booking_refunds, finality and ledger_rls migrations.
-- This is explicit DEV provisioning, not a production startup migration.
-- The actual DEV login sc_booking_dev_737 inherits the NOLOGIN/NOBYPASSRLS
-- sport_center_app role. PROD has a LOGIN role of that name and is rejected.
-- Reference: reviewed refund SQL and existing PROD backend-role policies.
-- Preserve the stricter DEV booking mirror/company policies and all other roles.
-- No financial rows, anonymous access, DELETE grants or worker flags are changed.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $dev_guard$
DECLARE
  relation_name text;
  item record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname='sport_center_app' AND NOT rolcanlogin
      AND NOT rolbypassrls AND NOT rolsuper
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname='sc_booking_dev_737' AND rolcanlogin
      AND NOT rolbypassrls AND NOT rolsuper AND rolinherit
  ) THEN
    RAISE EXCEPTION 'REFUND_DEV_ACCESS_TARGET_REJECTED';
  END IF;
  IF NOT pg_has_role('sc_booking_dev_737','sport_center_app','USAGE') THEN
    RAISE EXCEPTION 'REFUND_DEV_ACCESS_ROLE_MEMBERSHIP_REQUIRED';
  END IF;
  IF to_regclass('sport_center.booking_refund_requests') IS NULL
    OR to_regclass('sport_center.booking_refund_scope') IS NULL
    OR to_regclass('sport_center.booking_refund_payments') IS NULL THEN
    RAISE EXCEPTION 'REFUND_DEV_ACCESS_SCHEMA_REQUIRED';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname='public'
      AND tablename='sport_bookings' AND policyname='sport_center_app_booking_mirror_read'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname='public'
      AND tablename='sport_bookings' AND policyname='sport_center_app_booking_mirror_status'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname='public'
      AND tablename='companies' AND policyname='sport_center_app_mapped_company_read'
  ) THEN
    RAISE EXCEPTION 'REFUND_DEV_ACCESS_EXISTING_MIRROR_POLICIES_REQUIRED';
  END IF;

  -- Do not change whether RLS is enabled on a shared table.
  FOREACH relation_name IN ARRAY ARRAY[
    'public.sport_bookings','public.sport_payments','public.accounting_entries',
    'public.accounting_entry_lines','public.accounting_journals','public.chart_of_accounts',
    'public.gl_tax_lines','public.bank_mutations','public.company_bank_accounts',
    'public.financial_periods','public.accounting_period_locks','public.financial_closings',
    'public.fleet_ledger_entries','sport_center.booking_groups','sport_center.bank_mutations',
    'sport_center.accounting_journals','sport_center.accounting_journal_lines',
    'sport_center.tax_transactions','sport_center.bank_journal_entries',
    'sport_center.bank_account_balances','sport_center.booking_cancellations',
    'sport_center.bank_reconciliation_matches','sport_center.accounting_period_locks',
    'sport_center.bank_reconciliation_closing'
  ] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid=to_regclass(relation_name) AND relrowsecurity) THEN
      RAISE EXCEPTION 'REFUND_DEV_ACCESS_RLS_REQUIRED: %',relation_name;
    END IF;
  END LOOP;

  -- A permissive UPDATE policy from another workflow could defeat WITH CHECK
  -- false on the four row-lock-only objects. Stop for review if one appears.
  FOR item IN SELECT p.polname,p.polrelid::regclass AS relation_name
    FROM pg_policy p
    WHERE p.polrelid IN (
      'public.sport_payments'::regclass,'sport_center.tax_transactions'::regclass,
      'sport_center.bank_journal_entries'::regclass,'sport_center.bank_reconciliation_matches'::regclass
    ) AND p.polcmd IN ('w','*') AND p.polname<>'sc_refund_dev_lock_only'
      AND (0::oid=ANY(p.polroles) OR EXISTS (
        SELECT 1 FROM unnest(p.polroles) AS policy_role
        WHERE policy_role<>0 AND pg_has_role('sc_booking_dev_737',policy_role,'USAGE')
      ))
  LOOP
    RAISE EXCEPTION 'REFUND_DEV_ACCESS_LOCK_POLICY_REVIEW_REQUIRED: %.%',item.relation_name,item.polname;
  END LOOP;
END
$dev_guard$;

-- Existing DEV grants already cover sc_booking_id and status/updated_at.
-- Keep both canonical-mapping mirror policies and the mapped-company policy.
GRANT SELECT(id,booking_number,company_id,customer_id),
      UPDATE(payment_status)
  ON public.sport_bookings TO sport_center_app;

GRANT SELECT(id,booking_id,source_payment_id,amount,status,posting_status,entry_id,company_id),
      UPDATE(id)
  ON public.sport_payments TO sport_center_app;

-- Public reads include the exact refund queries and existing trigger lookups.
GRANT SELECT(id,source,source_payment_id,company_id,status,total_debit,total_credit,
             journal_id,is_voided,is_reversed,provider_reference,date,source_id,entry_number,created_by_id)
  ON public.accounting_entries TO sport_center_app;
GRANT SELECT(id,entry_id,account_id,debit,credit)
  ON public.accounting_entry_lines TO sport_center_app;
GRANT SELECT(id,code,type,company_id,is_active)
  ON public.accounting_journals TO sport_center_app;
GRANT SELECT(id,code,name,type,company_id,is_active,is_postable)
  ON public.chart_of_accounts TO sport_center_app;
GRANT SELECT(id,company_id,accounting_entry_id,tax_type,rate,base_amount,tax_amount,direction)
  ON public.gl_tax_lines TO sport_center_app;
GRANT SELECT(id,company_id,bank_account_id,amount,direction,accounting_posted,
             journal_entry_id,bank_reference,canonical_key,status,source_classification,
             suspected_duplicate,source_app,source_table,source_id)
  ON public.bank_mutations TO sport_center_app;
GRANT SELECT(id,company_id,is_active,account_type,currency,account_number,coa_id)
  ON public.company_bank_accounts TO sport_center_app;
GRANT SELECT(company_id,year,month,is_closed,override_allowed)
  ON public.financial_periods TO sport_center_app;
GRANT SELECT(company_id,year,month,status)
  ON public.accounting_period_locks TO sport_center_app;
GRANT SELECT(company_id,period,status)
  ON public.financial_closings TO sport_center_app;
GRANT SELECT(id,company_id,ledger_date,period,source_type,source_id,source_ref,
             account_id,account_code,debit,credit)
  ON public.fleet_ledger_entries TO sport_center_app;

GRANT INSERT(entry_number,journal_id,date,ref,description,status,entry_status,source,
             source_id,total_debit,total_credit,company_id,correlation_id,created_by_id,
             governance_flags,source_schema,source_module,source_table,bank_account_id,
             provider_reference,ledger_source_type,ledger_source_id),
      UPDATE(status,entry_status,posted_at)
  ON public.accounting_entries TO sport_center_app;
GRANT INSERT(entry_id,account_id,description,debit,credit,company_id,
             source_module,source_table,source_id)
  ON public.accounting_entry_lines TO sport_center_app;
GRANT INSERT(company_id,accounting_entry_id,tax_type,rate,base_amount,tax_amount,
             direction,period,entity_type,entity_id,is_reported)
  ON public.gl_tax_lines TO sport_center_app;
-- fn_sync_entry_line_to_ledger is an existing SECURITY INVOKER trigger.
GRANT INSERT(company_id,ledger_date,period,source_type,source_id,source_ref,
             account_id,account_code,account_name,account_type,debit,credit,description,created_by)
  ON public.fleet_ledger_entries TO sport_center_app;

-- Source SELECT grants are already held by the actual DEV login. Repeat only
-- the relations used by this workflow for the shared application role; SELECT *
-- is part of the refund source/evidence snapshot contract on several of them.
GRANT SELECT ON
  sport_center.booking_groups,sport_center.bank_mutations,
  sport_center.accounting_journals,sport_center.accounting_journal_lines,
  sport_center.tax_transactions,sport_center.bank_journal_entries,
  sport_center.bank_account_balances,sport_center.booking_cancellations,
  sport_center.bank_reconciliation_matches,sport_center.accounting_period_locks,
  sport_center.bank_reconciliation_closing
  TO sport_center_app;
GRANT UPDATE(status,notes,updated_at)
  ON sport_center.booking_groups TO sport_center_app;
GRANT UPDATE(status,transaction_type,approved_by,approved_at,updated_at,accounting_posted,journal_id)
  ON sport_center.bank_mutations TO sport_center_app;
GRANT INSERT(booking_id,payment_id,company_id,order_number,journal_type,status,
             debit_account,debit_amount,credit_revenue_account,credit_revenue_amount,
             credit_ppn_account,credit_ppn_amount,journal_date,is_reversal,reversal_of_id,
             notes,source_schema,source_table,source_id,correlation_id),
      UPDATE(status)
  ON sport_center.accounting_journals TO sport_center_app;
GRANT INSERT(journal_id,line_type,account_code,account_name,amount,description)
  ON sport_center.accounting_journal_lines TO sport_center_app;
GRANT INSERT(reference_type,reference_id,reference_number,tax_code,tax_rate,dpp,tax_amount,
             transaction_date,status,transaction_type,reversal_of_id,dpp_nilai_lain,grand_total),
      UPDATE(id)
  ON sport_center.tax_transactions TO sport_center_app;
GRANT INSERT(company_id,journal_id,mutation_id,direction,amount,debit_account_code,debit_account_name,
             credit_account_code,credit_account_name,memo,candidate_type,candidate_id,posted_by),
      UPDATE(id)
  ON sport_center.bank_journal_entries TO sport_center_app;
GRANT INSERT(bank_account_id,company_id,current_balance,updated_at),
      UPDATE(current_balance,updated_at)
  ON sport_center.bank_account_balances TO sport_center_app;
GRANT INSERT(booking_id,cancelled_by,cancelled_by_user_id,reason,refund_amount,refund_status),
      UPDATE(cancelled_by,cancelled_by_user_id,reason,refund_amount,refund_status)
  ON sport_center.booking_cancellations TO sport_center_app;
GRANT UPDATE(id) ON sport_center.bank_reconciliation_matches TO sport_center_app;

-- PostgreSQL 17 requires a table privilege stronger than SELECT for SHARE
-- locks. MAINTAIN permits the existing five-table period lock without granting
-- UPDATE/DELETE/TRUNCATE rights over financial period or closing records.
GRANT MAINTAIN ON
  public.financial_periods,public.accounting_period_locks,public.financial_closings,
  sport_center.accounting_period_locks,sport_center.bank_reconciliation_closing
  TO sport_center_app;

GRANT USAGE ON SEQUENCE
  public.accounting_entries_id_seq,public.accounting_entry_lines_id_seq,
  public.gl_tax_lines_id_seq,public.fleet_ledger_entries_id_seq,
  sport_center.accounting_journals_id_seq,sport_center.accounting_journal_lines_id_seq,
  sport_center.tax_transactions_id_seq,sport_center.bank_journal_entries_id_seq,
  sport_center.bank_account_balances_id_seq,sport_center.booking_cancellations_id_seq
  TO sport_center_app;

-- Existing PROD policies admit this trusted backend role. DEV gets only the
-- operations its refund SQL needs; column ACLs above restrict writable fields.
-- Existing public bank/period/ledger refund policies are retained unchanged.
DO $policies$
DECLARE
  item record;
  policy_name text;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('public','sport_payments','SELECT'),
    ('public','accounting_entries','SELECT'),
    ('public','accounting_entries','INSERT'),
    ('public','accounting_entries','UPDATE'),
    ('public','accounting_entry_lines','SELECT'),
    ('public','accounting_entry_lines','INSERT'),
    ('public','accounting_journals','SELECT'),
    ('public','chart_of_accounts','SELECT'),
    ('public','gl_tax_lines','SELECT'),
    ('public','gl_tax_lines','INSERT'),
    ('sport_center','booking_groups','SELECT'),
    ('sport_center','booking_groups','UPDATE'),
    ('sport_center','bank_mutations','SELECT'),
    ('sport_center','bank_mutations','UPDATE'),
    ('sport_center','accounting_journals','SELECT'),
    ('sport_center','accounting_journals','INSERT'),
    ('sport_center','accounting_journals','UPDATE'),
    ('sport_center','accounting_journal_lines','SELECT'),
    ('sport_center','accounting_journal_lines','INSERT'),
    ('sport_center','tax_transactions','SELECT'),
    ('sport_center','tax_transactions','INSERT'),
    ('sport_center','bank_journal_entries','SELECT'),
    ('sport_center','bank_journal_entries','INSERT'),
    ('sport_center','bank_account_balances','SELECT'),
    ('sport_center','bank_account_balances','INSERT'),
    ('sport_center','bank_account_balances','UPDATE'),
    ('sport_center','booking_cancellations','SELECT'),
    ('sport_center','booking_cancellations','INSERT'),
    ('sport_center','booking_cancellations','UPDATE'),
    ('sport_center','bank_reconciliation_matches','SELECT'),
    ('sport_center','accounting_period_locks','SELECT'),
    ('sport_center','bank_reconciliation_closing','SELECT')
  ) AS required_policy(schema_name,table_name,operation) LOOP
    policy_name := 'sc_refund_dev_' || lower(item.operation);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I',policy_name,item.schema_name,item.table_name);
    EXECUTE format('CREATE POLICY %I ON %I.%I FOR %s TO sport_center_app %s',
      policy_name,item.schema_name,item.table_name,item.operation,
      CASE item.operation
        WHEN 'SELECT' THEN 'USING (true)'
        WHEN 'INSERT' THEN 'WITH CHECK (true)'
        ELSE 'USING (true) WITH CHECK (true)'
      END);
  END LOOP;

  FOR item IN SELECT * FROM (VALUES
    ('public','sport_payments'),
    ('sport_center','tax_transactions'),
    ('sport_center','bank_journal_entries'),
    ('sport_center','bank_reconciliation_matches')
  ) AS lock_target(schema_name,table_name) LOOP
    -- PostgreSQL requires an UPDATE privilege and USING visibility for
    -- SELECT FOR SHARE/UPDATE. WITH CHECK(false) rejects actual UPDATEs.
    EXECUTE format('DROP POLICY IF EXISTS sc_refund_dev_lock_only ON %I.%I',item.schema_name,item.table_name);
    EXECUTE format('CREATE POLICY sc_refund_dev_lock_only ON %I.%I FOR UPDATE TO sport_center_app USING (true) WITH CHECK (false)',
      item.schema_name,item.table_name);
  END LOOP;
END
$policies$;
COMMIT;
