-- Restore the completed-snapshot join for the existing backend role.
-- Table privileges and device observation timestamps remain unchanged.
BEGIN;

ALTER TABLE sport_center.gym_x904_lan_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS gym_x904_lan_state_backend_read
  ON sport_center.gym_x904_lan_state;

CREATE POLICY gym_x904_lan_state_backend_read
  ON sport_center.gym_x904_lan_state
  FOR SELECT
  TO sport_center_app
  USING (device_serial = 'TDBD234200545');

COMMIT;
