-- Disposable PostgreSQL only, AFTER the existing v9 policy contract has passed.
\set ON_ERROR_STOP on
DO $$ BEGIN IF current_database()<>'bayu_delegation_policy_ci' THEN RAISE EXCEPTION 'BAYU_POLICY_QA_DATABASE_REQUIRED'; END IF; END $$;
CREATE SCHEMA bayu_case_private_dev;
ALTER TABLE sport_center.case_principals SET SCHEMA bayu_case_private_dev;
ALTER TABLE bayu_case_private_dev.case_principals RENAME TO principals;
ALTER ROLE bayu_case_review_qa RENAME TO sc_bayu_case_review_dev;
ALTER ROLE sc_bayu_case_review_dev CONNECTION LIMIT 0;
-- Reproduce actual catalog's column-only grants and sequence USAGE-only.
ALTER TABLE public.approval_requests ADD COLUMN qa_private_witness text DEFAULT 'QA_PRIVATE_NOT_READABLE';
REVOKE SELECT,INSERT ON public.approval_requests FROM sc_bayu_case_review_dev;
GRANT SELECT(approval_type,approved_at,approved_by,approver_role,company_id,decided_at,decided_by,doc_id,doc_number,doc_type,id,metadata,module,requested_by,status) ON public.approval_requests TO sc_bayu_case_review_dev;
GRANT INSERT(approval_type,approved_at,approved_by,approver_role,company_id,decided_at,decided_by,doc_id,doc_number,doc_type,metadata,module,requested_by,status) ON public.approval_requests TO sc_bayu_case_review_dev;
REVOKE SELECT ON SEQUENCE public.approval_requests_id_seq FROM sc_bayu_case_review_dev;

CREATE ROLE sc_bayu_review_login_dev NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS CONNECTION LIMIT 0;
GRANT sc_bayu_case_review_dev TO sc_bayu_review_login_dev;
GRANT USAGE ON SCHEMA bayu_case_private_dev TO sc_bayu_case_review_dev,bayu_case_otp_qa;
ALTER POLICY bayu_review_case_read ON public.approval_requests RENAME TO bayu_review_case_read_dev;
ALTER POLICY bayu_review_case_insert ON public.approval_requests RENAME TO bayu_review_case_insert_dev;
DO $$ DECLARE q text; c text; BEGIN
 SELECT qual INTO STRICT q FROM pg_policies WHERE schemaname='public' AND tablename='approval_requests' AND policyname='bayu_review_case_read_dev';
 SELECT with_check INTO STRICT c FROM pg_policies WHERE schemaname='public' AND tablename='approval_requests' AND policyname='bayu_review_case_insert_dev';
 EXECUTE format('CREATE POLICY bayu_review_case_read_limit_dev ON public.approval_requests AS RESTRICTIVE FOR SELECT TO sc_bayu_case_review_dev USING (%s)',q);
 EXECUTE format('CREATE POLICY bayu_review_case_insert_limit_dev ON public.approval_requests AS RESTRICTIVE FOR INSERT TO sc_bayu_case_review_dev WITH CHECK (%s)',c);
END $$;
CREATE TABLE sport_center.qris_email_transactions_dev(id int);
-- Explicit witnesses for the intended no-write boundary.
CREATE TABLE sport_center.accounting_journals(id int PRIMARY KEY,amount numeric);
CREATE TABLE sport_center.accounting_journal_lines(id int PRIMARY KEY,amount numeric);
CREATE TABLE public.accounting_entry_lines(id int PRIMARY KEY,amount numeric);
CREATE TABLE public.fleet_ledger_entries(id int PRIMARY KEY,amount numeric);
INSERT INTO sport_center.accounting_journals VALUES (1128,300000);
INSERT INTO sport_center.accounting_journal_lines VALUES (1,300000);
INSERT INTO public.accounting_entry_lines VALUES (1,300000);
INSERT INTO public.fleet_ledger_entries VALUES (1,300000);
SELECT policyname,md5(coalesce(qual,'')) AS qual_hash,md5(coalesce(with_check,'')) AS check_hash FROM pg_policies WHERE schemaname='public' AND tablename='approval_requests' AND 'sc_bayu_case_review_dev'=ANY(roles) ORDER BY policyname;
-- Immutable evidence table for the disposable fixture, inaccessible to role.
CREATE SCHEMA qa_v10_evidence;
CREATE TABLE qa_v10_evidence.baseline(kind text PRIMARY KEY,value jsonb NOT NULL);
INSERT INTO qa_v10_evidence.baseline VALUES
 ('approvals',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.approval_requests a)),
 ('otp',(SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM public.bizportal_email_otp_codes o)),
 ('principals',(SELECT jsonb_agg(to_jsonb(b) ORDER BY kind) FROM bayu_case_private_dev.principals b)),
 ('roles',(SELECT jsonb_agg(jsonb_build_array(rolname,rolcanlogin,rolsuper,rolbypassrls,rolinherit,rolcreatedb,rolcreaterole,rolconnlimit) ORDER BY rolname) FROM pg_roles WHERE rolname IN('sc_bayu_case_review_dev','sc_bayu_review_login_dev','bayu_case_otp_qa','bayu_existing_booking_qa','bayu_existing_release_qa'))),
 ('memberships',(SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY roleid,member,grantor),'[]'::jsonb) FROM pg_auth_members m)),
 ('other_policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY schemaname,tablename,policyname) FROM pg_policies p WHERE NOT(schemaname='public' AND tablename='approval_requests' AND 'sc_bayu_case_review_dev'=ANY(roles)))),
 ('acl',(SELECT jsonb_agg(jsonb_build_array(c.oid,c.relacl) ORDER BY c.oid) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','sport_center','bayu_case_private_dev') AND c.relkind IN ('r','S'))),
 ('column_acl',(SELECT jsonb_agg(jsonb_build_array(a.attrelid,a.attnum,a.attacl) ORDER BY a.attrelid,a.attnum) FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','sport_center','bayu_case_private_dev') AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped));
