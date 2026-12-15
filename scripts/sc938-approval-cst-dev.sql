-- CST-DEV only. Run as one reviewed migration on the verified DEV project.
-- Require prior approval of the exact migration; verify CST-DEV project outside SQL.
-- Stop only the DEV release-approval service before applying. Preserve all history.
-- The existing CI fixture and rehearsal must never be run against a live database.
DO $sc938$
DECLARE
  phase integer;
  matched integer;
  history_before text;
  history_after text;
BEGIN
  PERFORM pg_catalog.set_config('search_path', 'pg_catalog,public', true);
  PERFORM pg_catalog.set_config('lock_timeout', '2s', true);
  IF current_database() <> 'postgres' OR NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'sc_release_approval_dev'
      AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
  ) THEN
    RAISE EXCEPTION 'SC938_DEV_ROLE_OR_DATABASE_MISMATCH';
  END IF;
  LOCK TABLE public.bizportal_email_otp_codes, public.approval_requests
    IN SHARE ROW EXCLUSIVE MODE NOWAIT;
  IF EXISTS (SELECT 1 FROM public.bizportal_email_otp_codes
      WHERE purpose IN ('sport-center-release:Travelintrips/Sport-Center-Admin:915:a1ff588f06c78cd87ed3f0d045f9b4533c695809',
                        'sport-center-release:Travelintrips/Sport-Center-Admin:939:02e233285c0727c0793ef6c7d2164a9ee37d7da4',
                        'sport-center-release:Travelintrips/Sport-Center-Admin:938:8b5c79b5d4fee85cf8088fc71a9a1b717a50ad81')
      AND expires_at > clock_timestamp() AND verified_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.approval_requests
      WHERE module='sport_center' AND doc_type='release_approval' AND doc_id=938)
  THEN
    RAISE EXCEPTION 'SC938_PENDING_OTP_OR_EXISTING_RECEIPT';
  END IF;
  SELECT md5(coalesce(string_agg(to_jsonb(a)::text, '|' ORDER BY a.id), '')) INTO history_before
    FROM public.approval_requests a
    WHERE a.module='sport_center' AND a.doc_type='release_approval';
  -- Check both sides of the change inside the same atomic block.
  FOR phase IN 1..2 LOOP
    SELECT count(*) INTO matched FROM pg_policies p
    JOIN (VALUES
      ('sc_release_approval_otp_insert', 'bizportal_email_otp_codes', 'INSERT', '74b1bffb402ca93d13701bdc14514894', 'bd4fb6a9cdee5cbb7b0d8e95215be0e8'),
      ('sc_release_approval_otp_select', 'bizportal_email_otp_codes', 'SELECT', 'f6bc13e47ba3ef9b9a3ccab1803cb144', 'fda47850d4bc2f4d72efed577a36b167'),
      ('sc_release_approval_otp_update', 'bizportal_email_otp_codes', 'UPDATE', '2e578188de102188f4d6fd4638692040', '0ba3421424ebf8d6803a69ffe2ef3c78'),
      ('sc_release_approval_receipt_insert', 'approval_requests', 'INSERT', '0ee4fe225fd02832a12fa6abdffc6181', '184c720a082e4f80eb7f3a3302e303df'),
      ('sc_release_approval_receipt_select', 'approval_requests', 'SELECT', 'dfd7ef3fbda318f98943ef87cd11c495', 'af3b6227415aaa4979046bc50870cc54')
    ) expected(policy_name, table_name, command_name, before_hash, after_hash)
      ON p.policyname=expected.policy_name AND p.tablename=expected.table_name
      AND p.cmd=expected.command_name
      AND md5(coalesce(p.qual,'') || '|' || coalesce(p.with_check,'')) =
          CASE WHEN phase=1 THEN expected.before_hash ELSE expected.after_hash END
    JOIN pg_class c ON c.relname=p.tablename AND c.relnamespace='public'::regnamespace
    WHERE p.schemaname='public' AND c.relrowsecurity AND p.permissive='PERMISSIVE'
      AND p.roles=ARRAY['sc_release_approval_dev']::name[];
    IF matched <> 5 OR (SELECT count(*) FROM pg_policies
      WHERE schemaname='public' AND tablename IN ('approval_requests','bizportal_email_otp_codes')
        AND 'sc_release_approval_dev'=ANY(roles)) <> 5 THEN
      RAISE EXCEPTION 'SC938_POLICY_CONTRACT_CHANGED_PHASE_%', phase;
    END IF;
    EXIT WHEN phase=2;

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
  END LOOP;
  SELECT md5(coalesce(string_agg(to_jsonb(a)::text, '|' ORDER BY a.id), '')) INTO history_after
    FROM public.approval_requests a
    WHERE a.module='sport_center' AND a.doc_type='release_approval';
  IF history_before IS DISTINCT FROM history_after THEN
    RAISE EXCEPTION 'SC938_RELEASE_HISTORY_CHANGED';
  END IF;
END
$sc938$;
