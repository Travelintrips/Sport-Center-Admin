-- MANUAL DBA MIGRATION ONLY. Not executed by CI or deployed automatically.
-- RLS policy for sport_center_app UPDATE stays unchanged and DENIED.
-- Dedicated, parameterized, least-authority transition in a non-API schema.
-- Production release requires independent review and isolated PostgreSQL tests.

BEGIN;
CREATE SCHEMA IF NOT EXISTS sport_center_internal;
REVOKE ALL ON SCHEMA sport_center_internal FROM PUBLIC;
GRANT USAGE ON SCHEMA sport_center_internal TO sport_center_app;

CREATE OR REPLACE FUNCTION sport_center_internal.x904_reassign_verified_nonmember(
  p_owner_id bigint,
  p_pin text,
  p_old_uid integer,
  p_new_uid integer,
  p_new_name text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE
  v_old_uid integer;
  v_old_name text;
  v_old_verified_by text;
  v_old_verified_at timestamptz;
  v_owner_role text;
  v_new_uid integer;
  v_new_name text;
  v_role integer;
  v_observed_at timestamptz;
  v_user_count integer;
  v_users jsonb;
  v_affected integer;
BEGIN
  -- The caller must be the server-only app role, never web or anonymous.
  IF session_user <> 'sport_center_app' THEN
    RAISE EXCEPTION 'X904_REASSIGN_CALLER_DENIED';
  END IF;
  IF p_owner_id IS NULL OR p_owner_id<=0
  THEN RAISE EXCEPTION 'X904_REASSIGN_OWNER_NOT_ACTIVE'; END IF;
  SELECT a.role::text INTO v_owner_role
  FROM sport_center.users a
  WHERE a.id=p_owner_id AND a.role::text IN ('owner','super_admin')
    AND a.account_status::text='active';
  IF NOT FOUND THEN RAISE EXCEPTION 'X904_REASSIGN_OWNER_NOT_ACTIVE'; END IF;

  IF p_pin IS NULL OR p_pin !~ '^[0-9]{1,8}$'
     OR p_pin=ANY(ARRAY['237','79','12','200','10','78','90','13','17','11','15'])
     OR p_old_uid IS NULL OR p_new_uid IS NULL
     OR p_old_uid<=0 OR p_new_uid<=0 OR p_old_uid=p_new_uid
     OR p_new_name IS NULL OR p_new_name !~ '^[A-Za-z0-9 ._-]{2,24}$'
  THEN RAISE EXCEPTION 'X904_REASSIGN_INVALID_IDENTITY'; END IF;

  PERFORM pg_advisory_xact_lock(904212);

  SELECT r.device_uid,r.display_name,r.verified_by,r.verified_at
    INTO v_old_uid,v_old_name,v_old_verified_by,v_old_verified_at
  FROM sport_center.x904_verified_nonmember_identities r
  WHERE r.device_serial='TDBD234200545' AND r.user_pin=p_pin
    AND r.verification_state='verified' AND r.revoked_at IS NULL
  FOR UPDATE;
  IF NOT FOUND OR v_old_uid<>p_old_uid THEN
    RAISE EXCEPTION 'X904_REASSIGN_STALE_REGISTRY';
  END IF;

  SELECT u.device_uid,u.display_name,u.device_role
    INTO v_new_uid,v_new_name,v_role
  FROM sport_center.gym_x904_lan_users u
  WHERE u.device_serial='TDBD234200545' AND u.user_pin=p_pin;
  IF NOT FOUND OR v_new_uid<>p_new_uid OR v_new_name<>p_new_name OR v_role<>0 THEN
    RAISE EXCEPTION 'X904_REASSIGN_INVENTORY_MISMATCH';
  END IF;

  SELECT s.observed_at,s.user_count,s.users
    INTO v_observed_at,v_user_count,v_users
  FROM sport_center.gym_x904_access_snapshots s
  WHERE s.device_serial='TDBD234200545'
  ORDER BY s.snapshot_id DESC LIMIT 1;
  IF NOT FOUND OR v_observed_at IS NULL
     OR v_observed_at>clock_timestamp()
     OR v_observed_at<clock_timestamp()-interval '5 minutes'
     OR jsonb_typeof(v_users)<>'array'
     OR jsonb_array_length(v_users)<>v_user_count
     OR NOT v_users @> jsonb_build_array(jsonb_build_object(
       'pin',p_pin,'name',p_new_name,'role',0,'group',2,'enabled',true))
     OR (SELECT count(*) FROM jsonb_array_elements(v_users) AS x(item)
         WHERE x.item->>'pin'=p_pin)<>1
  THEN RAISE EXCEPTION 'X904_REASSIGN_FRESH_GROUP2_REQUIRED'; END IF;

  -- No inherited entitlement, name ambiguity, live grants or queued writes.
  IF EXISTS (
    SELECT 1 FROM sport_center.gym_x904_member_mapping m
    WHERE m.device_serial='TDBD234200545' AND m.user_pin=p_pin
  ) OR EXISTS (
    SELECT 1 FROM sport_center.sport_memberships m
    WHERE lower(trim(m.name))=lower(trim(p_new_name))
  ) OR EXISTS (
    SELECT 1 FROM sport_center.gym_x904_lan_users u
    WHERE u.device_serial='TDBD234200545' AND u.user_pin<>p_pin
      AND lower(trim(u.display_name))=lower(trim(p_new_name))
  ) OR EXISTS (
    SELECT 1 FROM sport_center.x904_nonmember_daily_access a
    WHERE a.device_serial='TDBD234200545' AND a.user_pin=p_pin
      AND a.access_state IN ('pending','active','review_required')
  ) OR EXISTS (
    SELECT 1 FROM sport_center.x904_user_commands c
    WHERE c.device_serial='TDBD234200545' AND c.user_pin=p_pin
      AND c.state IN ('queued','claimed')
  )
  THEN RAISE EXCEPTION 'X904_REASSIGN_CONFLICT'; END IF;

  UPDATE sport_center.x904_verified_nonmember_identities
     SET device_uid=p_new_uid,display_name=p_new_name,
         verified_by='owner-reenrollment:'||p_owner_id::text,
         verified_at=clock_timestamp(),updated_at=clock_timestamp()
   WHERE device_serial='TDBD234200545' AND user_pin=p_pin
     AND device_uid=p_old_uid AND verification_state='verified'
     AND revoked_at IS NULL;
  GET DIAGNOSTICS v_affected = ROW_COUNT;
  IF v_affected<>1 THEN RAISE EXCEPTION 'X904_REASSIGN_ATOMIC_UPDATE_FAILED'; END IF;

  -- The audit is inseparable from the privileged registry mutation. An audit
  -- failure aborts the whole PostgreSQL transaction; no unaudited transfer.
  INSERT INTO sport_center.audit_logs
    (user_id,user_name,user_role,action,entity,entity_id,"before","after")
  VALUES (p_owner_id,'X904 Owner Reenrollment',v_owner_role,
    'x904_registry_reenrollment_verified','x904_verified_nonmember_identities',
    p_new_uid,
    jsonb_build_object('pin',p_pin,'uid',p_old_uid,'name',v_old_name,
      'oldVerifiedBy',v_old_verified_by,'oldVerifiedAt',v_old_verified_at),
    jsonb_build_object('pin',p_pin,'uid',p_new_uid,'name',p_new_name,
      'ownerAttested',true,'hasBooking',false,'hasPayment',false,
      'machineCommandIssued',false,'requiredDeviceGroup',2));
  RETURN true;
END;
$body$;

REVOKE ALL ON FUNCTION sport_center_internal.x904_reassign_verified_nonmember(
  bigint,text,integer,integer,text) FROM PUBLIC;
-- DO NOT GRANT EXECUTE to sport_center_app yet. The p_owner_id argument
-- can be forged by any database caller with EXECUTE; authenticated Owner
-- approval must be cryptographically bound and checked INSIDE this function
-- before a separate audited DBA provisioning step grants permission.
-- GRANT deliberately omitted: this migration is NOT release-ready.
COMMIT;
