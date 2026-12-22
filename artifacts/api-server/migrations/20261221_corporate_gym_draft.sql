-- Additive candidate schema. Apply ONLY in a separately approved isolated DEV.
-- Drafts are deliberately not gym entitlements or financial documents.
BEGIN;
-- New, dedicated role: never inherit sport_center_app or grant this role to clients.
-- Login provisioning is a separate approved DEV-only operation; no password in SQL.
DO $$
BEGIN
 IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='sport_center' AND c.relname IN ('users','sport_memberships','gym_x904_member_mapping') AND c.relrowsecurity) <> 3 THEN
   RAISE EXCEPTION 'CORPORATE_OPS_REFERENCE_RLS_REQUIRED';
 END IF;
END $$;
CREATE ROLE sc_corporate_ops_dev NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA sport_center TO sc_corporate_ops_dev;
-- Existing policies are untouched; narrowly scoped additive SELECT policies only.
GRANT SELECT (id,name,company_name,role,account_status,account_type,payment_terms_days)
  ON sport_center.users TO sc_corporate_ops_dev;
GRANT SELECT (id,name) ON sport_center.sport_memberships TO sc_corporate_ops_dev;
GRANT SELECT (membership_id,status,device_serial) ON sport_center.gym_x904_member_mapping TO sc_corporate_ops_dev;
CREATE POLICY corporate_ops_user_read ON sport_center.users FOR SELECT TO sc_corporate_ops_dev
  -- The actual CST-DEV user_role enum has no 'owner' label; text comparison
  -- retains the original authorized labels without altering the existing enum.
  USING (account_type='company' OR role::text IN ('owner','admin','super_admin'));
CREATE POLICY corporate_ops_member_read ON sport_center.sport_memberships FOR SELECT TO sc_corporate_ops_dev USING (true);
CREATE POLICY corporate_ops_mapping_read ON sport_center.gym_x904_member_mapping FOR SELECT TO sc_corporate_ops_dev
  USING (device_serial='TDBD234200545');
CREATE TABLE sport_center.corporate_gym_contract_drafts (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  contract_number text NOT NULL CHECK (length(btrim(contract_number)) BETWEEN 1 AND 100),
  start_date date NOT NULL,
  end_date date NOT NULL CHECK (end_date >= start_date),
  seat_count integer NOT NULL CHECK (seat_count BETWEEN 1 AND 10000),
  rate_per_seat bigint NOT NULL CHECK (rate_per_seat BETWEEN 1 AND 100000000),
  top_days integer NOT NULL CHECK (top_days BETWEEN 0 AND 365),
  billing_cycle text NOT NULL CHECK (billing_cycle IN ('monthly','contract')),
  created_by integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, contract_number)
);
CREATE TABLE sport_center.corporate_gym_roster_drafts (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contract_id integer NOT NULL REFERENCES sport_center.corporate_gym_contract_drafts(id) ON DELETE RESTRICT,
  employee_code text NOT NULL CHECK (length(btrim(employee_code)) BETWEEN 1 AND 100),
  employee_name text NOT NULL CHECK (length(btrim(employee_name)) BETWEEN 1 AND 200),
  membership_id integer REFERENCES sport_center.sport_memberships(id) ON DELETE RESTRICT,
  added_by integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  added_at timestamptz NOT NULL DEFAULT now(),
  replaced_at timestamptz,
  replaced_by integer REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  replaces_id integer UNIQUE REFERENCES sport_center.corporate_gym_roster_drafts(id) ON DELETE RESTRICT,
  CHECK ((replaced_at IS NULL) = (replaced_by IS NULL))
);
CREATE UNIQUE INDEX corporate_gym_active_employee_draft ON sport_center.corporate_gym_roster_drafts (contract_id,employee_code) WHERE replaced_at IS NULL;
CREATE UNIQUE INDEX corporate_gym_active_member_draft ON sport_center.corporate_gym_roster_drafts (membership_id) WHERE replaced_at IS NULL AND membership_id IS NOT NULL;
CREATE TABLE sport_center.corporate_gym_draft_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contract_id integer NOT NULL REFERENCES sport_center.corporate_gym_contract_drafts(id) ON DELETE RESTRICT,
  actor_id integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('CREATE_DRAFT','ADD_EMPLOYEE','REPLACE_DRAFT_EMPLOYEE')),
  before_roster_id integer REFERENCES sport_center.corporate_gym_roster_drafts(id) ON DELETE RESTRICT,
  after_roster_id integer REFERENCES sport_center.corporate_gym_roster_drafts(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- No PostgREST access. Only the dedicated server-only role can read or write draft data.
-- Confirm the environment role before applying; no public/client grants.
ALTER TABLE sport_center.corporate_gym_contract_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_roster_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_draft_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_contract_drafts FORCE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_roster_drafts FORCE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_draft_audit FORCE ROW LEVEL SECURITY;
REVOKE ALL ON sport_center.corporate_gym_contract_drafts, sport_center.corporate_gym_roster_drafts, sport_center.corporate_gym_draft_audit FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON sport_center.corporate_gym_contract_drafts, sport_center.corporate_gym_roster_drafts, sport_center.corporate_gym_draft_audit FROM sport_center_app;
REVOKE ALL ON SEQUENCE sport_center.corporate_gym_contract_drafts_id_seq, sport_center.corporate_gym_roster_drafts_id_seq, sport_center.corporate_gym_draft_audit_id_seq FROM PUBLIC, anon, authenticated, service_role, sport_center_app;
GRANT SELECT, INSERT ON sport_center.corporate_gym_contract_drafts, sport_center.corporate_gym_roster_drafts TO sc_corporate_ops_dev;
GRANT UPDATE (replaced_at,replaced_by) ON sport_center.corporate_gym_roster_drafts TO sc_corporate_ops_dev;
GRANT INSERT ON sport_center.corporate_gym_draft_audit TO sc_corporate_ops_dev;
GRANT USAGE ON SEQUENCE sport_center.corporate_gym_contract_drafts_id_seq, sport_center.corporate_gym_roster_drafts_id_seq, sport_center.corporate_gym_draft_audit_id_seq TO sc_corporate_ops_dev;
CREATE POLICY corporate_gym_contract_read ON sport_center.corporate_gym_contract_drafts FOR SELECT TO sc_corporate_ops_dev USING (true);
CREATE POLICY corporate_gym_contract_insert ON sport_center.corporate_gym_contract_drafts FOR INSERT TO sc_corporate_ops_dev WITH CHECK (true);
CREATE POLICY corporate_gym_roster_read ON sport_center.corporate_gym_roster_drafts FOR SELECT TO sc_corporate_ops_dev USING (true);
CREATE POLICY corporate_gym_roster_insert ON sport_center.corporate_gym_roster_drafts FOR INSERT TO sc_corporate_ops_dev WITH CHECK (replaced_at IS NULL AND replaced_by IS NULL);
CREATE POLICY corporate_gym_roster_replace ON sport_center.corporate_gym_roster_drafts FOR UPDATE TO sc_corporate_ops_dev USING (replaced_at IS NULL) WITH CHECK (replaced_at IS NOT NULL AND replaced_by IS NOT NULL);
CREATE POLICY corporate_gym_audit_insert ON sport_center.corporate_gym_draft_audit FOR INSERT TO sc_corporate_ops_dev WITH CHECK (true);
COMMIT;
