-- Controlled DBA rollout required BEFORE enabling the reused-PIN Owner endpoint.
-- The currently deployed sport_center_app UPDATE policy is deliberately
-- WITH CHECK(false). Do not weaken/remove that policy or grant broad writes.
-- This ADDITIVE exception permits ONLY a previously verified PIN whose UID
-- has changed and whose current ordinary user is held in Group 2.
-- Authenticated Owner approval and immutable audit are enforced by the
-- /admin/gym-x904/nonmember-registry-review/reassign backend transaction.
-- Do NOT apply automatically in CI or on production.
BEGIN;
DROP POLICY IF EXISTS gym_nonmember_registry_owner_reenrollment_update
  ON sport_center.x904_verified_nonmember_identities;
CREATE POLICY gym_nonmember_registry_owner_reenrollment_update
ON sport_center.x904_verified_nonmember_identities
AS PERMISSIVE FOR UPDATE TO sport_center_app
USING (
  device_serial='TDBD234200545'
  AND verification_state='verified' AND revoked_at IS NULL
  AND EXISTS (
    SELECT 1 FROM sport_center.gym_x904_lan_users u
    WHERE u.device_serial=x904_verified_nonmember_identities.device_serial
      AND u.user_pin=x904_verified_nonmember_identities.user_pin
      AND u.device_role=0 AND u.device_uid<>x904_verified_nonmember_identities.device_uid
  )
  AND NOT EXISTS (
    SELECT 1 FROM sport_center.gym_x904_member_mapping m
    WHERE m.device_serial=x904_verified_nonmember_identities.device_serial
      AND m.user_pin=x904_verified_nonmember_identities.user_pin
  )
  AND NOT EXISTS (
    SELECT 1 FROM sport_center.x904_nonmember_daily_access a
    WHERE a.device_serial=x904_verified_nonmember_identities.device_serial
      AND a.user_pin=x904_verified_nonmember_identities.user_pin
      AND a.access_state IN ('pending','active','review_required')
  )
  AND NOT EXISTS (
    SELECT 1 FROM sport_center.x904_user_commands c
    WHERE c.device_serial=x904_verified_nonmember_identities.device_serial
      AND c.user_pin=x904_verified_nonmember_identities.user_pin
      AND c.state IN ('queued','claimed')
  )
)
WITH CHECK (
  device_serial='TDBD234200545'
  AND verification_state='verified' AND revoked_at IS NULL
  AND verified_by ~ '^owner-reenrollment:[1-9][0-9]*$'
  AND verified_at>=now()-interval '30 seconds'
  AND verified_at<=now()+interval '5 seconds'
  AND updated_at>=now()-interval '30 seconds'
  AND EXISTS (
    SELECT 1 FROM sport_center.gym_x904_lan_users u
    WHERE u.device_serial=x904_verified_nonmember_identities.device_serial
      AND u.user_pin=x904_verified_nonmember_identities.user_pin
      AND u.device_uid=x904_verified_nonmember_identities.device_uid
      AND u.display_name=x904_verified_nonmember_identities.display_name
      AND u.device_role=0
  )
  AND EXISTS (
    SELECT 1 FROM (
      SELECT observed_at,user_count,users
      FROM sport_center.gym_x904_access_snapshots s
      WHERE s.device_serial='TDBD234200545'
      ORDER BY snapshot_id DESC LIMIT 1
    ) fresh
    WHERE fresh.observed_at BETWEEN now()-interval '5 minutes' AND now()
      AND jsonb_array_length(fresh.users)=fresh.user_count
      AND fresh.users @> jsonb_build_array(jsonb_build_object(
        'pin',x904_verified_nonmember_identities.user_pin,
        'name',x904_verified_nonmember_identities.display_name,
        'role',0,'group',2,'enabled',true))
  )
  AND NOT EXISTS (
    SELECT 1 FROM sport_center.gym_x904_member_mapping m
    WHERE m.device_serial=x904_verified_nonmember_identities.device_serial
      AND m.user_pin=x904_verified_nonmember_identities.user_pin
  )
  AND NOT EXISTS (
    SELECT 1 FROM sport_center.sport_memberships m
    WHERE lower(trim(m.name))=lower(trim(x904_verified_nonmember_identities.display_name))
  )
  AND NOT EXISTS (
    SELECT 1 FROM sport_center.gym_x904_lan_users u
    WHERE u.device_serial=x904_verified_nonmember_identities.device_serial
      AND u.user_pin<>x904_verified_nonmember_identities.user_pin
      AND lower(trim(u.display_name))=lower(trim(x904_verified_nonmember_identities.display_name))
  )
  AND NOT EXISTS (
    SELECT 1 FROM sport_center.x904_nonmember_daily_access a
    WHERE a.device_serial=x904_verified_nonmember_identities.device_serial
      AND a.user_pin=x904_verified_nonmember_identities.user_pin
      AND a.access_state IN ('pending','active','review_required')
  )
  AND NOT EXISTS (
    SELECT 1 FROM sport_center.x904_user_commands c
    WHERE c.device_serial=x904_verified_nonmember_identities.device_serial
      AND c.user_pin=x904_verified_nonmember_identities.user_pin
      AND c.state IN ('queued','claimed')
  )
);
COMMIT;
