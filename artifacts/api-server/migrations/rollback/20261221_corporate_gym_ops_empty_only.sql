-- Only after disabling feature ingress and verifying the exact DEV database.
-- Preserve all operator data: refuse rollback if any of the three tables has rows.
BEGIN;
LOCK TABLE sport_center.corporate_gym_draft_audit, sport_center.corporate_gym_roster_drafts, sport_center.corporate_gym_contract_drafts IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM sport_center.corporate_gym_draft_audit)
     OR EXISTS (SELECT 1 FROM sport_center.corporate_gym_roster_drafts)
     OR EXISTS (SELECT 1 FROM sport_center.corporate_gym_contract_drafts) THEN
    RAISE EXCEPTION 'CORPORATE_GYM_OPS_ROLLBACK_REFUSED_NONEMPTY';
  END IF;
END $$;
DROP TABLE sport_center.corporate_gym_draft_audit;
DROP TABLE sport_center.corporate_gym_roster_drafts;
DROP TABLE sport_center.corporate_gym_contract_drafts;
DROP POLICY corporate_ops_user_read ON sport_center.users;
DROP POLICY corporate_ops_member_read ON sport_center.sport_memberships;
DROP POLICY corporate_ops_mapping_read ON sport_center.gym_x904_member_mapping;
REVOKE SELECT (id,name,company_name,role,account_status,account_type,payment_terms_days) ON sport_center.users FROM sc_corporate_ops_dev;
REVOKE SELECT (id,name) ON sport_center.sport_memberships FROM sc_corporate_ops_dev;
REVOKE SELECT (membership_id,status,device_serial) ON sport_center.gym_x904_member_mapping FROM sc_corporate_ops_dev;
REVOKE USAGE ON SCHEMA sport_center FROM sc_corporate_ops_dev;
DROP ROLE sc_corporate_ops_dev;
COMMIT;
