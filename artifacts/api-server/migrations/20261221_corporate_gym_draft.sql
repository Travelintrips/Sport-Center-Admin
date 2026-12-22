-- Additive candidate schema. Apply ONLY in a separately approved isolated DEV.
-- Drafts are deliberately not gym entitlements or financial documents.
BEGIN;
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
-- No PostgREST access. Only the existing server-only role can read or write draft data.
-- Confirm the environment role before applying; no public/client grants.
ALTER TABLE sport_center.corporate_gym_contract_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_roster_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_draft_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sport_center.corporate_gym_contract_drafts, sport_center.corporate_gym_roster_drafts, sport_center.corporate_gym_draft_audit FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON sport_center.corporate_gym_contract_drafts, sport_center.corporate_gym_roster_drafts, sport_center.corporate_gym_draft_audit FROM sport_center_app;
REVOKE ALL ON SEQUENCE sport_center.corporate_gym_contract_drafts_id_seq, sport_center.corporate_gym_roster_drafts_id_seq, sport_center.corporate_gym_draft_audit_id_seq FROM PUBLIC, anon, authenticated, service_role, sport_center_app;
GRANT SELECT, INSERT ON sport_center.corporate_gym_contract_drafts, sport_center.corporate_gym_roster_drafts TO sport_center_app;
GRANT UPDATE (replaced_at,replaced_by) ON sport_center.corporate_gym_roster_drafts TO sport_center_app;
GRANT INSERT ON sport_center.corporate_gym_draft_audit TO sport_center_app;
GRANT USAGE ON SEQUENCE sport_center.corporate_gym_contract_drafts_id_seq, sport_center.corporate_gym_roster_drafts_id_seq, sport_center.corporate_gym_draft_audit_id_seq TO sport_center_app;
CREATE POLICY corporate_gym_contract_read ON sport_center.corporate_gym_contract_drafts FOR SELECT TO sport_center_app USING (true);
CREATE POLICY corporate_gym_contract_insert ON sport_center.corporate_gym_contract_drafts FOR INSERT TO sport_center_app WITH CHECK (true);
CREATE POLICY corporate_gym_roster_read ON sport_center.corporate_gym_roster_drafts FOR SELECT TO sport_center_app USING (true);
CREATE POLICY corporate_gym_roster_insert ON sport_center.corporate_gym_roster_drafts FOR INSERT TO sport_center_app WITH CHECK (replaced_at IS NULL AND replaced_by IS NULL);
CREATE POLICY corporate_gym_roster_replace ON sport_center.corporate_gym_roster_drafts FOR UPDATE TO sport_center_app USING (replaced_at IS NULL) WITH CHECK (replaced_at IS NOT NULL AND replaced_by IS NOT NULL);
CREATE POLICY corporate_gym_audit_insert ON sport_center.corporate_gym_draft_audit FOR INSERT TO sport_center_app WITH CHECK (true);
COMMIT;
