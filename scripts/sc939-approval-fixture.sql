-- Disposable PostgreSQL only. Require loopback or the exact CI service for this run.
DO $fixture$
BEGIN
  IF current_database() <> 'release_approval_ci'
     OR (inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
         AND current_setting('sc939.ci_cluster', true) IS DISTINCT FROM
             (SELECT system_identifier::text FROM pg_catalog.pg_control_system()))
     OR to_regrole('sc_release_approval_dev') IS NOT NULL THEN
    RAISE EXCEPTION 'SC939_DISPOSABLE_DATABASE_REQUIRED';
  END IF;
END
$fixture$;
SET LOCAL sc939.fixture='isolated';
SET LOCAL search_path=pg_catalog,public;
-- Match the DEV role enum so pg_get_expr retains the explicit role-to-text cast.
CREATE TYPE sport_center.user_role AS ENUM ('owner','admin');
ALTER TABLE sport_center.users ALTER COLUMN role TYPE sport_center.user_role
  USING role::sport_center.user_role;
CREATE ROLE sc_release_approval_dev NOLOGIN NOBYPASSRLS;
GRANT USAGE ON SCHEMA sport_center, public TO sc_release_approval_dev;
GRANT SELECT ON sport_center.users,public.users TO sc_release_approval_dev;
GRANT SELECT,INSERT,UPDATE(verified_at) ON public.bizportal_email_otp_codes TO sc_release_approval_dev;
GRANT SELECT,INSERT ON public.approval_requests TO sc_release_approval_dev;
GRANT USAGE ON SEQUENCE public.bizportal_email_otp_codes_id_seq, public.approval_requests_id_seq TO sc_release_approval_dev;
ALTER TABLE public.bizportal_email_otp_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approval_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY sc_release_approval_otp_insert ON public.bizportal_email_otp_codes FOR INSERT TO sc_release_approval_dev
  WITH CHECK (((purpose = 'sport-center-release:Travelintrips/Sport-Center-Admin:915:a1ff588f06c78cd87ed3f0d045f9b4533c695809'::text) AND (code_hash IS NULL) AND (verified_at IS NULL) AND (attempts = 0) AND (lower(btrim(email)) IN ( SELECT lower(btrim(s.email)) AS lower
   FROM (sport_center.users s
     JOIN users p ON ((lower(btrim(p.email)) = lower(btrim(s.email)))))
  WHERE (((s.role)::text = ANY (ARRAY['owner'::text, 'admin'::text])) AND (lower(COALESCE(s.account_status, ''::text)) = 'active'::text) AND (p.role = 'super_admin'::text) AND (p.system_role = 'super_admin'::text) AND (p.is_active IS TRUE) AND (lower(COALESCE(p.status, ''::text)) = 'active'::text) AND (p.company_id IS NULL))))));

CREATE POLICY sc_release_approval_otp_select ON public.bizportal_email_otp_codes FOR SELECT TO sc_release_approval_dev
  USING (((purpose = 'sport-center-release:Travelintrips/Sport-Center-Admin:915:a1ff588f06c78cd87ed3f0d045f9b4533c695809'::text) AND (lower(btrim(email)) IN ( SELECT lower(btrim(s.email)) AS lower
   FROM (sport_center.users s
     JOIN users p ON ((lower(btrim(p.email)) = lower(btrim(s.email)))))
  WHERE (((s.role)::text = ANY (ARRAY['owner'::text, 'admin'::text])) AND (lower(COALESCE(s.account_status, ''::text)) = 'active'::text) AND (p.role = 'super_admin'::text) AND (p.system_role = 'super_admin'::text) AND (p.is_active IS TRUE) AND (lower(COALESCE(p.status, ''::text)) = 'active'::text) AND (p.company_id IS NULL))))));

CREATE POLICY sc_release_approval_otp_update ON public.bizportal_email_otp_codes FOR UPDATE TO sc_release_approval_dev
  USING (((purpose = 'sport-center-release:Travelintrips/Sport-Center-Admin:915:a1ff588f06c78cd87ed3f0d045f9b4533c695809'::text) AND (lower(btrim(email)) IN ( SELECT lower(btrim(s.email)) AS lower
   FROM (sport_center.users s
     JOIN users p ON ((lower(btrim(p.email)) = lower(btrim(s.email)))))
  WHERE (((s.role)::text = ANY (ARRAY['owner'::text, 'admin'::text])) AND (lower(COALESCE(s.account_status, ''::text)) = 'active'::text) AND (p.role = 'super_admin'::text) AND (p.system_role = 'super_admin'::text) AND (p.is_active IS TRUE) AND (lower(COALESCE(p.status, ''::text)) = 'active'::text) AND (p.company_id IS NULL))))))
  WITH CHECK (((purpose = 'sport-center-release:Travelintrips/Sport-Center-Admin:915:a1ff588f06c78cd87ed3f0d045f9b4533c695809'::text) AND (lower(btrim(email)) IN ( SELECT lower(btrim(s.email)) AS lower
   FROM (sport_center.users s
     JOIN users p ON ((lower(btrim(p.email)) = lower(btrim(s.email)))))
  WHERE (((s.role)::text = ANY (ARRAY['owner'::text, 'admin'::text])) AND (lower(COALESCE(s.account_status, ''::text)) = 'active'::text) AND (p.role = 'super_admin'::text) AND (p.system_role = 'super_admin'::text) AND (p.is_active IS TRUE) AND (lower(COALESCE(p.status, ''::text)) = 'active'::text) AND (p.company_id IS NULL))))));

CREATE POLICY sc_release_approval_receipt_insert ON public.approval_requests FOR INSERT TO sc_release_approval_dev
  WITH CHECK (((company_id = 1) AND (module = 'sport_center'::text) AND (doc_type = 'release_approval'::text) AND (doc_id = 915) AND (status = 'approved'::text) AND (approver_role = 'owner'::text) AND (approval_type = 'signed_email_otp'::text) AND (approved_by IS NOT NULL) AND (requested_by = approved_by) AND (decided_by = approved_by) AND (approved_at IS NOT NULL) AND (decided_at = approved_at) AND ((metadata ->> 'purpose'::text) = 'sport_center_release_approval_v1'::text) AND ((metadata ->> 'repository'::text) = 'Travelintrips/Sport-Center-Admin'::text) AND ((metadata ->> 'head_sha'::text) = 'a1ff588f06c78cd87ed3f0d045f9b4533c695809'::text) AND ((metadata ->> 'target_environment'::text) = 'production'::text) AND ((metadata ->> 'otpEvidenceId'::text) ~ '^[0-9]+$'::text) AND (EXISTS ( SELECT 1
   FROM (sport_center.users s
     JOIN users p ON ((lower(btrim(p.email)) = lower(btrim(s.email)))))
  WHERE ((lower(btrim(s.email)) = lower(btrim(approval_requests.approved_by))) AND ((s.role)::text = ANY (ARRAY['owner'::text, 'admin'::text])) AND (lower(COALESCE(s.account_status, ''::text)) = 'active'::text) AND (p.role = 'super_admin'::text) AND (p.system_role = 'super_admin'::text) AND (p.is_active IS TRUE) AND (lower(COALESCE(p.status, ''::text)) = 'active'::text) AND (p.company_id IS NULL)))) AND (EXISTS ( SELECT 1
   FROM bizportal_email_otp_codes otp
  WHERE (((otp.id)::text = (approval_requests.metadata ->> 'otpEvidenceId'::text)) AND (otp.purpose = 'sport-center-release:Travelintrips/Sport-Center-Admin:915:a1ff588f06c78cd87ed3f0d045f9b4533c695809'::text) AND (lower(btrim(otp.email)) = lower(btrim(approval_requests.approved_by))) AND (otp.verified_at = approval_requests.approved_at) AND (otp.code_hash IS NULL))))));

CREATE POLICY sc_release_approval_receipt_select ON public.approval_requests FOR SELECT TO sc_release_approval_dev
  USING (((company_id = 1) AND (module = 'sport_center'::text) AND (doc_type = 'release_approval'::text) AND (doc_id = 915) AND (status = 'approved'::text) AND ((metadata ->> 'purpose'::text) = 'sport_center_release_approval_v1'::text) AND ((metadata ->> 'repository'::text) = 'Travelintrips/Sport-Center-Admin'::text) AND ((metadata ->> 'head_sha'::text) = 'a1ff588f06c78cd87ed3f0d045f9b4533c695809'::text)));
