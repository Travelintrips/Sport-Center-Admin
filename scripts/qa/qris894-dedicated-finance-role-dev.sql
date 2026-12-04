-- DEV-only Issue #894: dormant (NOLOGIN) purpose-scoped finance role.
-- Do NOT use the existing sc_booking_dev_737 booking role for bank/OTP privileges.
-- Apply to CST-DEV only. No password, no LOGIN and no business data changes.
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='sc_booking_dev_737')
     OR NOT EXISTS (SELECT 1 FROM public.company_bank_accounts WHERE id=17 AND company_id=1 AND is_active AND account_number='1640006707220')
     OR EXISTS (SELECT 1 FROM public.company_bank_accounts WHERE id=2 AND company_id=1 AND account_number='1640006707220')
  THEN
    RAISE EXCEPTION 'QRIS894_DEV_PROJECT_IDENTITY_GUARD';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='sc_qris894_dev_finance') THEN
    CREATE ROLE sc_qris894_dev_finance NOLOGIN NOINHERIT NOBYPASSRLS NOCREATEDB NOCREATEROLE CONNECTION LIMIT 1;
  END IF;
END $guard$;
ALTER ROLE sc_qris894_dev_finance NOLOGIN NOINHERIT NOBYPASSRLS NOCREATEDB NOCREATEROLE CONNECTION LIMIT 1;
GRANT USAGE ON SCHEMA public,sport_center TO sc_qris894_dev_finance;

GRANT SELECT ON public.bank_mutations,public.bank_reconciliation_matches,
 public.company_bank_accounts,public.approval_requests,public.bizportal_email_otp_codes,
 sport_center.sport_payments,sport_center.accounting_journals,
 sport_center.payment_settlement_batches,sport_center.payment_settlement_items,
 sport_center.qris_mdr_source_correction_audit TO sc_qris894_dev_finance;

GRANT INSERT ON public.approval_requests,public.bizportal_email_otp_codes,
 sport_center.qris_mdr_source_correction_audit TO sc_qris894_dev_finance;
GRANT UPDATE (attempts,verified_at,code_hash) ON public.bizportal_email_otp_codes TO sc_qris894_dev_finance;
GRANT UPDATE (mdr_rate,mdr_amount,net_amount) ON sport_center.sport_payments TO sc_qris894_dev_finance;
-- Trigger sync_payment_accounting_journal updates these metadata fields
-- even if their value remains unchanged. Financial journal amount fields
-- debit/credit/gross/status remain ungranted and protected by the DB trigger.
GRANT UPDATE (payment_method,payment_provider,provider_name,provider_id,
 bank_account_id,expected_settlement_date,settlement_status,mdr_rate,mdr_amount,
 provider_reference,provider_order_id,merchant_trade_no,provider_trade_no,company_id)
 ON sport_center.accounting_journals TO sc_qris894_dev_finance;
GRANT USAGE ON SEQUENCE public.approval_requests_id_seq,public.bizportal_email_otp_codes_id_seq,
 sport_center.qris_mdr_source_correction_audit_id_seq TO sc_qris894_dev_finance;

CREATE POLICY qris894_dev_bank_read ON public.bank_mutations
 FOR SELECT TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND id=434494 AND company_id=1
 AND transaction_date::text='2026-11-14' AND direction='IN' AND status='unmatched'
 AND bank_account_id='17');
CREATE POLICY qris894_dev_bank_registry_read ON public.company_bank_accounts
 FOR SELECT TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND id=17 AND company_id=1 AND is_active
 AND lower(bank_name) LIKE '%mandiri%' AND account_number='1640006707220');
CREATE POLICY qris894_dev_bank_match_read ON public.bank_reconciliation_matches
 FOR SELECT TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND mutation_id=434494);

CREATE POLICY qris894_dev_payment_read ON sport_center.sport_payments
 FOR SELECT TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND id IN (894,895,896,897) AND company_id=1
 AND payment_method='QRIS' AND payment_provider::text='mandiri_direct'
 AND status::text='confirmed' AND settlement_status='unsettled'
 AND expected_settlement_date='2026-11-14');
CREATE POLICY qris894_dev_payment_update ON sport_center.sport_payments
 FOR UPDATE TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND id IN (895,896) AND company_id=1
 AND payment_method='QRIS' AND payment_provider::text='mandiri_direct'
 AND status::text='confirmed' AND settlement_status='unsettled'
 AND expected_settlement_date='2026-11-14')
 WITH CHECK (CURRENT_USER=SESSION_USER AND id IN (895,896) AND company_id=1
 AND payment_method='QRIS' AND payment_provider::text='mandiri_direct'
 AND status::text='confirmed' AND settlement_status='unsettled'
 AND expected_settlement_date='2026-11-14');

CREATE POLICY qris894_dev_journal_read ON sport_center.accounting_journals
 FOR SELECT TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND company_id=1 AND payment_id IN (894,895,896,897)
 AND status='posted' AND journal_type='payment_confirmed');
CREATE POLICY qris894_dev_journal_update ON sport_center.accounting_journals
 FOR UPDATE TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND company_id=1 AND payment_id=895
 AND status='posted' AND journal_type='payment_confirmed')
 WITH CHECK (CURRENT_USER=SESSION_USER AND company_id=1 AND payment_id=895
 AND status='posted' AND journal_type='payment_confirmed');
CREATE POLICY qris894_dev_batch_read ON sport_center.payment_settlement_batches
 FOR SELECT TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND company_id=1 AND provider_code='mandiri_direct');
CREATE POLICY qris894_dev_items_read ON sport_center.payment_settlement_items
 FOR SELECT TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND payment_id IN (894,895,896,897));

CREATE POLICY qris894_dev_otp_read ON public.bizportal_email_otp_codes
 FOR SELECT TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND lower(email)='admcst001@gmail.com'
 AND purpose='qris-mdr-source-correction:1:434494:2026-11-14');
CREATE POLICY qris894_dev_otp_insert ON public.bizportal_email_otp_codes
 FOR INSERT TO sc_qris894_dev_finance
 WITH CHECK (CURRENT_USER=SESSION_USER AND lower(email)='admcst001@gmail.com'
 AND purpose='qris-mdr-source-correction:1:434494:2026-11-14' AND code_hash IS NOT NULL);
CREATE POLICY qris894_dev_otp_update ON public.bizportal_email_otp_codes
 FOR UPDATE TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND lower(email)='admcst001@gmail.com'
 AND purpose='qris-mdr-source-correction:1:434494:2026-11-14')
 WITH CHECK (CURRENT_USER=SESSION_USER AND lower(email)='admcst001@gmail.com'
 AND purpose='qris-mdr-source-correction:1:434494:2026-11-14');

CREATE POLICY qris894_dev_approval_read ON public.approval_requests
 FOR SELECT TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND company_id=1 AND module='sport_center'
 AND doc_type='qris_mdr_source_correction' AND doc_id=434494
 AND lower(approved_by)='admcst001@gmail.com');
CREATE POLICY qris894_dev_approval_insert ON public.approval_requests
 FOR INSERT TO sc_qris894_dev_finance
 WITH CHECK (CURRENT_USER=SESSION_USER AND company_id=1 AND module='sport_center'
 AND doc_type='qris_mdr_source_correction' AND doc_id=434494
 AND approval_type='signed_email_otp' AND status='approved'
 AND lower(approved_by)='admcst001@gmail.com'
 AND metadata->>'purpose'='qris_mdr_source_correction_894'
 AND metadata->>'report_source_type'='user_attested_screenshot'
 AND metadata->>'report_sha256'='87a92d520b92b7dd05f70f9003c5c9d80053cec672a73a83d2fce0cf051612eb');

CREATE POLICY qris894_dev_audit_read ON sport_center.qris_mdr_source_correction_audit
 FOR SELECT TO sc_qris894_dev_finance
 USING (CURRENT_USER=SESSION_USER AND company_id=1
 AND correction_key='mandiri:1:434494:2026-11-14' AND bank_mutation_id=434494);
CREATE POLICY qris894_dev_audit_insert ON sport_center.qris_mdr_source_correction_audit
 FOR INSERT TO sc_qris894_dev_finance
 WITH CHECK (CURRENT_USER=SESSION_USER AND company_id=1
 AND correction_key='mandiri:1:434494:2026-11-14' AND bank_mutation_id=434494
 AND settlement_date=DATE '2026-11-14'
 AND report_gross=510000 AND report_discount=3150 AND report_net=506850);
-- DO NOT ENABLE LOGIN here. No service is allowed to use this role yet.
