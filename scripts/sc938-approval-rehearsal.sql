-- SC938 rehearsal only, using the reviewed SC939 baseline. Run within the local rollback-only transaction.
-- This change never issues an OTP, edits an approval row or changes grants.
SET LOCAL search_path = pg_catalog, public;
DO $guard$
BEGIN
  IF current_database() <> 'release_approval_ci'
     OR (inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
         AND current_setting('sc939.ci_cluster', true) IS DISTINCT FROM
             (SELECT system_identifier::text FROM pg_catalog.pg_control_system()))
     OR current_setting('sc939.fixture', true) IS DISTINCT FROM 'isolated' THEN
    RAISE EXCEPTION 'SC938_LOCAL_TEST_ONLY';
  END IF;
  IF (SELECT count(*) FROM pg_policies p
    JOIN (VALUES
      ('sc_release_approval_otp_insert', 'bizportal_email_otp_codes', 'INSERT', '74b1bffb402ca93d13701bdc14514894'),
      ('sc_release_approval_otp_select', 'bizportal_email_otp_codes', 'SELECT', 'f6bc13e47ba3ef9b9a3ccab1803cb144'),
      ('sc_release_approval_otp_update', 'bizportal_email_otp_codes', 'UPDATE', '2e578188de102188f4d6fd4638692040'),
      ('sc_release_approval_receipt_insert', 'approval_requests', 'INSERT', '0ee4fe225fd02832a12fa6abdffc6181'),
      ('sc_release_approval_receipt_select', 'approval_requests', 'SELECT', 'dfd7ef3fbda318f98943ef87cd11c495')
    ) expected(policy_name, table_name, command_name, rule_hash)
      ON p.policyname=expected.policy_name AND p.tablename=expected.table_name
      AND p.cmd=expected.command_name
      AND md5(coalesce(p.qual,'') || '|' || coalesce(p.with_check,''))=expected.rule_hash
    WHERE p.schemaname='public' AND p.permissive='PERMISSIVE'
      AND p.roles=ARRAY['sc_release_approval_dev']::name[]) <> 5 THEN
    RAISE EXCEPTION 'SC938_EXPECTED_SC939_POLICIES_CHANGED';
  END IF;
END
$guard$;

-- Preserve all Owner, OTP evidence, receipt, company, date and role checks.
-- Retain history while limiting this service to the new release.
ALTER POLICY sc_release_approval_otp_insert ON public.bizportal_email_otp_codes
  WITH CHECK (((purpose = 'sport-center-release:Travelintrips/Sport-Center-Admin:938:8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81'::text) AND (code_hash IS NULL) AND (verified_at IS NULL) AND (attempts = 0) AND (lower(btrim(email)) IN ( SELECT lower(btrim(s.email)) AS lower
   FROM (sport_center.users s
     JOIN public.users p ON ((lower(btrim(p.email)) = lower(btrim(s.email)))))
  WHERE (((s.role)::text = ANY (ARRAY['owner'::text, 'admin'::text])) AND (lower(COALESCE(s.account_status, ''::text)) = 'active'::text) AND (p.role = 'super_admin'::text) AND (p.system_role = 'super_admin'::text) AND (p.is_active IS TRUE) AND (lower(COALESCE(p.status, ''::text)) = 'active'::text) AND (p.company_id IS NULL))))));

ALTER POLICY sc_release_approval_otp_select ON public.bizportal_email_otp_codes
  USING (((purpose = 'sport-center-release:Travelintrips/Sport-Center-Admin:938:8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81'::text) AND (lower(btrim(email)) IN ( SELECT lower(btrim(s.email)) AS lower
   FROM (sport_center.users s
     JOIN public.users p ON ((lower(btrim(p.email)) = lower(btrim(s.email)))))
  WHERE (((s.role)::text = ANY (ARRAY['owner'::text, 'admin'::text])) AND (lower(COALESCE(s.account_status, ''::text)) = 'active'::text) AND (p.role = 'super_admin'::text) AND (p.system_role = 'super_admin'::text) AND (p.is_active IS TRUE) AND (lower(COALESCE(p.status, ''::text)) = 'active'::text) AND (p.company_id IS NULL))))));

ALTER POLICY sc_release_approval_otp_update ON public.bizportal_email_otp_codes
  USING (((purpose = 'sport-center-release:Travelintrips/Sport-Center-Admin:938:8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81'::text) AND (lower(btrim(email)) IN ( SELECT lower(btrim(s.email)) AS lower
   FROM (sport_center.users s
     JOIN public.users p ON ((lower(btrim(p.email)) = lower(btrim(s.email)))))
  WHERE (((s.role)::text = ANY (ARRAY['owner'::text, 'admin'::text])) AND (lower(COALESCE(s.account_status, ''::text)) = 'active'::text) AND (p.role = 'super_admin'::text) AND (p.system_role = 'super_admin'::text) AND (p.is_active IS TRUE) AND (lower(COALESCE(p.status, ''::text)) = 'active'::text) AND (p.company_id IS NULL))))))
  WITH CHECK (((purpose = 'sport-center-release:Travelintrips/Sport-Center-Admin:938:8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81'::text) AND (lower(btrim(email)) IN ( SELECT lower(btrim(s.email)) AS lower
   FROM (sport_center.users s
     JOIN public.users p ON ((lower(btrim(p.email)) = lower(btrim(s.email)))))
  WHERE (((s.role)::text = ANY (ARRAY['owner'::text, 'admin'::text])) AND (lower(COALESCE(s.account_status, ''::text)) = 'active'::text) AND (p.role = 'super_admin'::text) AND (p.system_role = 'super_admin'::text) AND (p.is_active IS TRUE) AND (lower(COALESCE(p.status, ''::text)) = 'active'::text) AND (p.company_id IS NULL))))));

ALTER POLICY sc_release_approval_receipt_insert ON public.approval_requests
  WITH CHECK (((company_id = 1) AND (module = 'sport_center'::text) AND (doc_type = 'release_approval'::text) AND (doc_id = 938) AND (status = 'approved'::text) AND (approver_role = 'owner'::text) AND (approval_type = 'signed_email_otp'::text) AND (approved_by IS NOT NULL) AND (requested_by = approved_by) AND (decided_by = approved_by) AND (approved_at IS NOT NULL) AND (decided_at = approved_at) AND ((metadata ->> 'purpose'::text) = 'sport_center_release_approval_v1'::text) AND ((metadata ->> 'repository'::text) = 'Travelintrips/Sport-Center-Admin'::text) AND ((metadata ->> 'head_sha'::text) = '8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81'::text) AND ((metadata ->> 'target_environment'::text) = 'production'::text) AND ((metadata ->> 'otpEvidenceId'::text) ~ '^[0-9]+$'::text) AND (EXISTS ( SELECT 1
   FROM (sport_center.users s
     JOIN public.users p ON ((lower(btrim(p.email)) = lower(btrim(s.email)))))
  WHERE ((lower(btrim(s.email)) = lower(btrim(approval_requests.approved_by))) AND ((s.role)::text = ANY (ARRAY['owner'::text, 'admin'::text])) AND (lower(COALESCE(s.account_status, ''::text)) = 'active'::text) AND (p.role = 'super_admin'::text) AND (p.system_role = 'super_admin'::text) AND (p.is_active IS TRUE) AND (lower(COALESCE(p.status, ''::text)) = 'active'::text) AND (p.company_id IS NULL)))) AND (EXISTS ( SELECT 1
   FROM public.bizportal_email_otp_codes otp
  WHERE (((otp.id)::text = (approval_requests.metadata ->> 'otpEvidenceId'::text)) AND (otp.purpose = 'sport-center-release:Travelintrips/Sport-Center-Admin:938:8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81'::text) AND (lower(btrim(otp.email)) = lower(btrim(approval_requests.approved_by))) AND (otp.verified_at = approval_requests.approved_at) AND (otp.code_hash IS NULL))))));

ALTER POLICY sc_release_approval_receipt_select ON public.approval_requests
  USING (((company_id = 1) AND (module = 'sport_center'::text) AND (doc_type = 'release_approval'::text) AND (doc_id = 938) AND (status = 'approved'::text) AND ((metadata ->> 'purpose'::text) = 'sport_center_release_approval_v1'::text) AND ((metadata ->> 'repository'::text) = 'Travelintrips/Sport-Center-Admin'::text) AND ((metadata ->> 'head_sha'::text) = '8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81'::text)));
