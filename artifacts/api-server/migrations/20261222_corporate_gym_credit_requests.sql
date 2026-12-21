-- Candidate only. Apply only to an approved disposable DEV test database.
-- An approval or finance request is NOT an issued invoice, posted AR, or device command.
BEGIN;
CREATE TABLE sport_center.corporate_gym_credit_approvals (
  contract_id integer PRIMARY KEY REFERENCES sport_center.corporate_gym_contract_drafts(id) ON DELETE RESTRICT,
  approved_by integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  approved_at timestamptz NOT NULL DEFAULT now(),
  grace_days integer NOT NULL CHECK(grace_days BETWEEN 0 AND 30),
  proration text NOT NULL CHECK(proration IN ('full_period','daily')),
  roster_revision text NOT NULL CHECK(length(roster_revision)=64),
  approved_company_limit bigint NOT NULL CHECK(approved_company_limit>0),
  approved_top_days integer NOT NULL CHECK(approved_top_days BETWEEN 0 AND 365)
);
CREATE TABLE sport_center.corporate_gym_finance_requests (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contract_id integer NOT NULL REFERENCES sport_center.corporate_gym_credit_approvals(contract_id) ON DELETE RESTRICT,
  period_key text NOT NULL CHECK(period_key='contract' OR period_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  company_id integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  requested_by integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT now(),
  proposed_issue_date date NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL CHECK(period_end>=period_start),
  proposed_due_date date NOT NULL CHECK(proposed_due_date>=proposed_issue_date),
  subtotal_before_tax bigint NOT NULL CHECK(subtotal_before_tax>0),
  reserved_gross bigint NOT NULL CHECK(reserved_gross>=subtotal_before_tax),
  roster_snapshot jsonb NOT NULL CHECK(jsonb_typeof(roster_snapshot)='array' AND jsonb_array_length(roster_snapshot)>0),
  roster_revision text NOT NULL CHECK(length(roster_revision)=64),
  UNIQUE(contract_id,period_key)
);
CREATE TABLE sport_center.corporate_gym_replacement_requests (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contract_id integer NOT NULL REFERENCES sport_center.corporate_gym_credit_approvals(contract_id) ON DELETE RESTRICT,
  old_roster_id integer NOT NULL UNIQUE REFERENCES sport_center.corporate_gym_roster_drafts(id) ON DELETE RESTRICT,
  new_employee_code text NOT NULL CHECK(length(btrim(new_employee_code)) BETWEEN 1 AND 100),
  new_employee_name text NOT NULL CHECK(length(btrim(new_employee_name)) BETWEEN 1 AND 200),
  new_membership_id integer REFERENCES sport_center.sport_memberships(id) ON DELETE RESTRICT,
  requested_by integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT now(),
  desired_effective_date date NOT NULL,
  UNIQUE(contract_id,new_employee_code)
);
CREATE UNIQUE INDEX corporate_gym_replacement_member_request ON sport_center.corporate_gym_replacement_requests(new_membership_id) WHERE new_membership_id IS NOT NULL;
ALTER TABLE sport_center.corporate_gym_credit_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_finance_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE sport_center.corporate_gym_replacement_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sport_center.corporate_gym_credit_approvals,sport_center.corporate_gym_finance_requests,sport_center.corporate_gym_replacement_requests FROM PUBLIC,anon,authenticated,sport_center_app;
REVOKE ALL ON SEQUENCE sport_center.corporate_gym_finance_requests_id_seq,sport_center.corporate_gym_replacement_requests_id_seq FROM PUBLIC,anon,authenticated,sport_center_app;
GRANT SELECT,INSERT ON sport_center.corporate_gym_credit_approvals,sport_center.corporate_gym_finance_requests,sport_center.corporate_gym_replacement_requests TO sport_center_app;
GRANT USAGE ON SEQUENCE sport_center.corporate_gym_finance_requests_id_seq,sport_center.corporate_gym_replacement_requests_id_seq TO sport_center_app;
CREATE POLICY cg_approval_read ON sport_center.corporate_gym_credit_approvals FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_approval_insert ON sport_center.corporate_gym_credit_approvals FOR INSERT TO sport_center_app WITH CHECK(true);
CREATE POLICY cg_finance_request_read ON sport_center.corporate_gym_finance_requests FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_finance_request_insert ON sport_center.corporate_gym_finance_requests FOR INSERT TO sport_center_app WITH CHECK(true);
CREATE POLICY cg_replacement_request_read ON sport_center.corporate_gym_replacement_requests FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_replacement_request_insert ON sport_center.corporate_gym_replacement_requests FOR INSERT TO sport_center_app WITH CHECK(true);
COMMIT;
