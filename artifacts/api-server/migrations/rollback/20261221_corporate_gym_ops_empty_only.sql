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
COMMIT;
