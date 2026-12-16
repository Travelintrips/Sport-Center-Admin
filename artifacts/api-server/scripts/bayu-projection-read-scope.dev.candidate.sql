-- CST-DEV ONLY, explicitly targeted via project xssrfshdrtdfupgqwfdw.
-- Review-only scope expansion: existing NOLOGIN case reviewer, column SELECT.
-- Not in an automatic migration directory. No data, login, OTP or PROD changes.
DO $bayu_projection_read_scope$
DECLARE r record; table_count integer; policy_count integer; allowed_columns text[];
BEGIN
 PERFORM set_config('lock_timeout','3s',true);
 IF to_regclass('sport_center.qris_email_transactions_dev') IS NULL OR to_regclass('sport_center.qris_email_transactions') IS NOT NULL THEN
  RAISE EXCEPTION 'BAYU_DEV_SANDBOX_ONLY';
 END IF;
 SELECT * INTO r FROM pg_roles WHERE rolname='sc_bayu_case_review_dev';
 IF NOT FOUND OR r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolinherit OR r.rolcreatedb OR r.rolcreaterole OR r.rolconnlimit<>0 THEN
  RAISE EXCEPTION 'BAYU_EXISTING_DISABLED_REVIEW_ROLE_REQUIRED';
 END IF;
 SELECT count(*) INTO table_count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relname IN('accounting_entries','accounting_entry_lines','fleet_ledger_entries') AND c.relrowsecurity AND c.relowner<>r.oid;
 IF table_count<>3 THEN RAISE EXCEPTION 'BAYU_RLS_BASELINE_REQUIRED'; END IF;
 SELECT count(*) INTO policy_count FROM pg_policies
 WHERE schemaname='public' AND tablename IN('accounting_entries','accounting_entry_lines')
 AND roles=ARRAY['sc_bayu_case_review_dev']::name[] AND cmd='SELECT'
 AND ((policyname='bayu_case_source_read_dev' AND permissive='PERMISSIVE') OR (policyname='bayu_case_source_limit_dev' AND permissive='RESTRICTIVE'));
 IF policy_count<>4 THEN RAISE EXCEPTION 'BAYU_EXISTING_CASE_SCOPE_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename IN('accounting_entries','accounting_entry_lines','fleet_ledger_entries')
 AND policyname IN('bayu_projection_scope_company_dev','bayu_projection_fleet_scope_read_dev','bayu_projection_fleet_scope_limit_dev')) THEN
  RAISE EXCEPTION 'BAYU_PROJECTION_SCOPE_ALREADY_EXISTS';
 END IF;
 IF has_any_column_privilege(r.oid,'public.fleet_ledger_entries','SELECT')
 OR has_column_privilege(r.oid,'public.accounting_entries','entry_number','SELECT')
 OR has_column_privilege(r.oid,'public.accounting_entries','void_entry_id','SELECT')
 OR has_column_privilege(r.oid,'public.accounting_entry_lines','company_id','SELECT') THEN
  RAISE EXCEPTION 'BAYU_EXPECTED_READ_BASELINE_CHANGED';
 END IF;
 IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
 AND c.relname IN('accounting_entries','accounting_entry_lines','fleet_ledger_entries')
 AND (has_any_column_privilege(r.oid,c.oid,'INSERT') OR has_any_column_privilege(r.oid,c.oid,'UPDATE') OR has_table_privilege(r.oid,c.oid,'DELETE') OR has_table_privilege(r.oid,c.oid,'TRUNCATE'))) THEN
  RAISE EXCEPTION 'BAYU_FINANCIAL_WRITE_PRIVILEGE_PRESENT';
 END IF;
 -- The prior ID-based policies remain in place. Additional restrictions
 -- intersect them with company 1; no other role's policy is changed.
 CREATE POLICY bayu_projection_scope_company_dev ON public.accounting_entries AS RESTRICTIVE FOR SELECT TO sc_bayu_case_review_dev USING (company_id=1);
 CREATE POLICY bayu_projection_scope_company_dev ON public.accounting_entry_lines AS RESTRICTIVE FOR SELECT TO sc_bayu_case_review_dev USING (company_id=1);
 GRANT SELECT(entry_number,void_entry_id) ON public.accounting_entries TO sc_bayu_case_review_dev;
 GRANT SELECT(company_id) ON public.accounting_entry_lines TO sc_bayu_case_review_dev;
 -- Include both original source IDs, case-linked offset IDs, and references
 -- to the original headers. Any mismapped/extra case row is evidence drift;
 -- filtering it out would hide the anomaly. Never read other company rows.
 CREATE POLICY bayu_projection_fleet_scope_read_dev ON public.fleet_ledger_entries FOR SELECT TO sc_bayu_case_review_dev USING
 (company_id=1 AND ((source_type='sport_center_payment' AND source_id IN(530,540)) OR
 (source_type='historical_duplicate_reversal' AND source_id IN(33443,33462)) OR
 EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id IN(33443,33462) AND e.company_id=1 AND e.entry_number=fleet_ledger_entries.source_ref)));
 CREATE POLICY bayu_projection_fleet_scope_limit_dev ON public.fleet_ledger_entries AS RESTRICTIVE FOR SELECT TO sc_bayu_case_review_dev USING
 (company_id=1 AND ((source_type='sport_center_payment' AND source_id IN(530,540)) OR
 (source_type='historical_duplicate_reversal' AND source_id IN(33443,33462)) OR
 EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id IN(33443,33462) AND e.company_id=1 AND e.entry_number=fleet_ledger_entries.source_ref)));
 GRANT SELECT(id,company_id,account_id,debit,credit,source_type,source_id,source_ref,ledger_date,period,is_voided) ON public.fleet_ledger_entries TO sc_bayu_case_review_dev;
 SELECT array_agg(a.attname::text ORDER BY a.attname::text) INTO allowed_columns FROM pg_attribute a
 WHERE a.attrelid='public.fleet_ledger_entries'::regclass AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege(r.oid,a.attrelid,a.attnum,'SELECT');
 IF allowed_columns IS DISTINCT FROM ARRAY['account_id','company_id','credit','debit','id','is_voided','ledger_date','period','source_id','source_ref','source_type']::text[]
 OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN('accounting_entries','accounting_entry_lines','fleet_ledger_entries') AND (has_any_column_privilege(r.oid,c.oid,'INSERT') OR has_any_column_privilege(r.oid,c.oid,'UPDATE') OR has_table_privilege(r.oid,c.oid,'DELETE') OR has_table_privilege(r.oid,c.oid,'TRUNCATE'))) THEN
  RAISE EXCEPTION 'BAYU_LEAST_PRIVILEGE_POSTCHECK_FAILED';
 END IF;
END
$bayu_projection_read_scope$;
