-- Extend the existing automatic staging function; do not create a new callable API.
-- Owner, signature, ACL, RLS and the automatic-command source restriction stay unchanged.
DO $existing_function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
      WHERE p.oid=to_regprocedure('sport_center.x904_stage_new_nonmember_candidate(uuid)')
        AND p.prosecdef AND pg_get_userbyid(p.proowner)='postgres')
     OR EXISTS (SELECT 1 FROM pg_proc p,
          LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE p.oid=to_regprocedure('sport_center.x904_stage_new_nonmember_candidate(uuid)')
        AND a.grantee=0 AND a.privilege_type='EXECUTE') THEN
    RAISE EXCEPTION 'X904_EXISTING_STAGE_FUNCTION_SCOPE_REQUIRED';
  END IF;
END $existing_function$;

CREATE OR REPLACE FUNCTION sport_center.x904_stage_new_nonmember_candidate(p_command_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog','sport_center'
AS $function$
DECLARE
  c record;
  latest record;
  inv record;
  inserted_pin text;
  previous_identity sport_center.x904_verified_nonmember_identities%ROWTYPE;
  replacement_identity sport_center.x904_verified_nonmember_identities%ROWTYPE;
  first_snapshot sport_center.gym_x904_access_snapshots%ROWTYPE;
  prior_present sport_center.gym_x904_access_snapshots%ROWTYPE;
  history_row record;
  previous_id bigint;
  first_id bigint;
  first_payload_at timestamptz;
  prior_time timestamptz;
  absence_ids bigint[] := ARRAY[]::bigint[];
  changed_count integer;
  evaluated_at timestamptz;
BEGIN
  IF session_user NOT IN ('sport_center_app','postgres') THEN
    RAISE EXCEPTION 'X904_STAGE_CANDIDATE_UNAUTHORIZED';
  END IF;

  SELECT command_id,user_pin,created_at,completed_at,payload,result,requested_by,lease_token,attempts INTO c
  FROM sport_center.x904_user_commands
  WHERE command_id=p_command_id
    AND device_serial='TDBD234200545'
    AND command_type='SUSPEND_USER' AND state='completed'
    AND payload->>'source'='AUTO_NEW_ORDINARY_USER_DEFAULT_SUSPEND'
    AND result->>'readBackConfirmed'='true'
    AND result->>'afterGroup'='2'
  FOR UPDATE;
  IF NOT FOUND OR c.completed_at IS NULL THEN RETURN false; END IF;
  IF NOT coalesce(c.user_pin ~ '^[0-9]{1,8}$',false)
     OR NOT coalesce(c.payload->>'expectedUid' ~ '^[0-9]{1,5}$',false)
     OR length(btrim(c.payload->>'expectedName'))<2
     OR c.result->>'deviceUid' IS DISTINCT FROM c.payload->>'expectedUid' THEN RETURN false; END IF;

  SELECT snapshot_id,observed_at,user_count,users INTO latest
  FROM sport_center.gym_x904_access_snapshots
  WHERE device_serial='TDBD234200545'
  ORDER BY snapshot_id DESC LIMIT 1;
  IF NOT FOUND OR latest.observed_at<=c.completed_at
     OR jsonb_typeof(latest.users) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(latest.users)<>latest.user_count THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(latest.users) x(v)
    WHERE x.v->>'pin'=c.user_pin
      AND x.v->>'name'=c.payload->>'expectedName'
      AND x.v->>'role'='0' AND x.v->>'group'='2' AND x.v->>'enabled'='true') THEN RETURN false; END IF;

  SELECT device_uid,display_name,device_role INTO inv
  FROM sport_center.gym_x904_lan_users
  WHERE device_serial='TDBD234200545' AND user_pin=c.user_pin;
  IF NOT FOUND OR inv.device_role<>0
     OR inv.device_uid<>(c.payload->>'expectedUid')::integer
     OR inv.display_name<>c.payload->>'expectedName' THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM sport_center.gym_x904_member_mapping
    WHERE device_serial='TDBD234200545' AND user_pin=c.user_pin) THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM sport_center.x904_nonmember_daily_access
    WHERE device_serial='TDBD234200545' AND user_pin=c.user_pin
      AND (access_state IN ('pending','active') OR activated_at IS NOT NULL)) THEN RETURN false; END IF;

  -- Extend only the existing automatic ACK pathway. Manual commands and
  -- unchanged-UID renames do not authorize a new enrollment generation.
  SELECT * INTO previous_identity
  FROM sport_center.x904_verified_nonmember_identities
  WHERE device_serial='TDBD234200545' AND user_pin=c.user_pin;
  IF FOUND AND previous_identity.verification_state='verified'
     AND previous_identity.revoked_at IS NULL
     AND previous_identity.device_uid<>inv.device_uid THEN
    -- Ordinary/idempotent calls keep their existing fast path. This rare
    -- replacement branch must see current committed evidence, not a frozen view.
    IF current_setting('transaction_isolation')<>'read committed' THEN RETURN false; END IF;
    BEGIN
      LOCK TABLE sport_center.gym_x904_access_snapshots,
        sport_center.gym_x904_lan_users,
        sport_center.gym_x904_lan_state,
        sport_center.gym_x904_member_mapping,
        sport_center.x904_nonmember_daily_access,
        sport_center.x904_user_commands IN SHARE MODE NOWAIT;
      LOCK TABLE sport_center.x904_verified_nonmember_identities
        IN SHARE ROW EXCLUSIVE MODE NOWAIT;

      SELECT * INTO previous_identity
      FROM sport_center.x904_verified_nonmember_identities
      WHERE device_serial='TDBD234200545' AND user_pin=c.user_pin
      FOR UPDATE NOWAIT;
      IF NOT FOUND THEN RETURN false; END IF;
      IF previous_identity.device_uid=(c.payload->>'expectedUid')::integer
         AND previous_identity.display_name=c.payload->>'expectedName'
         AND previous_identity.verification_state='verified'
         AND previous_identity.revoked_at IS NULL THEN RETURN true; END IF;
      IF previous_identity.verification_state<>'verified'
         OR previous_identity.revoked_at IS NOT NULL
         OR previous_identity.device_uid=(c.payload->>'expectedUid')::integer THEN RETURN false; END IF;

      evaluated_at:=clock_timestamp();
      IF c.user_pin IN ('12','79','237','78','90','13','17','11','15')
         OR c.payload->>'expectedRole' IS DISTINCT FROM '0'
         OR c.lease_token IS NULL OR c.attempts<1
         OR c.result->>'deviceUid' IS DISTINCT FROM c.payload->>'expectedUid'
         OR c.result->>'beforeCount' IS DISTINCT FROM c.result->>'afterCount'
         OR NOT coalesce(c.result->>'afterCount' ~ '^[1-9][0-9]{0,3}$|^10000$',false)
         OR NOT coalesce(c.result->>'beforeGroup' IN ('1','2'),false)
         OR c.result->>'errorCode' IS NOT NULL
         OR c.completed_at<c.created_at OR c.completed_at>evaluated_at
         OR c.created_at<evaluated_at-interval '75 minutes' THEN RETURN false; END IF;
      PERFORM 1 FROM sport_center.users
      WHERE id=c.requested_by AND name='X904 AUTOMATION SERVICE'
        AND registration_source='system_x904_automation' AND account_status='inactive'
        AND email IS NULL AND password_hash IS NULL FOR SHARE NOWAIT;
      IF NOT FOUND THEN RETURN false; END IF;

      IF NOT coalesce(c.payload->>'previousSnapshotId' ~ '^[1-9][0-9]{0,17}$',false)
         OR NOT coalesce(c.payload->>'observedSnapshotId' ~ '^[1-9][0-9]{0,17}$',false)
         OR NOT coalesce(c.payload->>'firstObservedAt' ~
            '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$',false)
         THEN RETURN false; END IF;
      previous_id:=(c.payload->>'previousSnapshotId')::bigint;
      first_id:=(c.payload->>'observedSnapshotId')::bigint;
      BEGIN
        first_payload_at:=(c.payload->>'firstObservedAt')::timestamptz;
      EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
        RETURN false;
      END;

      SELECT * INTO first_snapshot FROM sport_center.gym_x904_access_snapshots
      WHERE device_serial='TDBD234200545' AND snapshot_id=first_id;
      IF NOT FOUND OR previous_id>=first_id
         OR first_snapshot.observed_at<=previous_identity.verified_at
         OR first_snapshot.observed_at>c.created_at
         OR first_snapshot.observed_at<evaluated_at-interval '75 minutes'
         OR date_trunc('milliseconds',first_snapshot.observed_at)
            IS DISTINCT FROM date_trunc('milliseconds',first_payload_at)
         OR jsonb_typeof(first_snapshot.users) IS DISTINCT FROM 'array'
         OR first_snapshot.user_count<=0 THEN RETURN false; END IF;
      IF jsonb_array_length(first_snapshot.users)<>first_snapshot.user_count
         OR (SELECT count(*) FROM jsonb_array_elements(first_snapshot.users) x(v)
             WHERE v->>'pin'=c.user_pin)<>1
         OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(first_snapshot.users) x(v)
             WHERE v->>'pin'=c.user_pin AND v->>'name'=c.payload->>'expectedName'
               AND v->>'role'='0' AND v->>'group'='1' AND v->>'enabled'='true')
         OR previous_id IS DISTINCT FROM (
             SELECT max(snapshot_id) FROM sport_center.gym_x904_access_snapshots
             WHERE device_serial='TDBD234200545' AND snapshot_id<first_id)
         THEN RETURN false; END IF;

      -- The most recent older presence must still be the audited old identity.
      SELECT * INTO prior_present FROM sport_center.gym_x904_access_snapshots
      WHERE device_serial='TDBD234200545' AND snapshot_id<first_id
        AND users @> jsonb_build_array(jsonb_build_object('pin',c.user_pin))
      ORDER BY snapshot_id DESC LIMIT 1;
      IF NOT FOUND OR prior_present.snapshot_id>=previous_id
         OR jsonb_typeof(prior_present.users) IS DISTINCT FROM 'array'
         OR prior_present.user_count<=0
         OR first_snapshot.observed_at-prior_present.observed_at<interval '6 minutes'
         THEN RETURN false; END IF;
      IF jsonb_array_length(prior_present.users)<>prior_present.user_count
         OR (SELECT count(*) FROM jsonb_array_elements(prior_present.users) x(v)
             WHERE v->>'pin'=c.user_pin)<>1
         OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(prior_present.users) x(v)
             WHERE v->>'pin'=c.user_pin AND v->>'role'='0'
               AND upper(regexp_replace(btrim(v->>'name'),'[[:space:]]+',' ','g'))=
                   upper(regexp_replace(btrim(previous_identity.display_name),'[[:space:]]+',' ','g')))
         THEN RETURN false; END IF;

      -- Check the last three consecutive absence observations, not an
      -- unbounded scan of months of absence. The gap definition matches the worker:
      -- first new observation minus last old presence >= 6 minutes, >= 2 absences.
      prior_time:=first_snapshot.observed_at;
      FOR history_row IN
        SELECT snapshot_id,observed_at,user_count,users
        FROM sport_center.gym_x904_access_snapshots
        WHERE device_serial='TDBD234200545'
          AND snapshot_id>prior_present.snapshot_id AND snapshot_id<first_id
        ORDER BY snapshot_id DESC LIMIT 3
      LOOP
        IF jsonb_typeof(history_row.users) IS DISTINCT FROM 'array'
           OR history_row.user_count<=0
           OR history_row.observed_at<=previous_identity.verified_at
           OR history_row.observed_at>=prior_time
           OR prior_time-history_row.observed_at>interval '10 minutes' THEN RETURN false; END IF;
        IF jsonb_array_length(history_row.users)<>history_row.user_count
           OR history_row.users @> jsonb_build_array(jsonb_build_object('pin',c.user_pin))
           THEN RETURN false; END IF;
        absence_ids:=array_append(absence_ids,history_row.snapshot_id);
        prior_time:=history_row.observed_at;
      END LOOP;
      IF cardinality(absence_ids)<2 OR absence_ids[1]<>previous_id THEN RETURN false; END IF;

      SELECT u.device_uid,u.display_name,u.device_role,u.last_seen_at,
             ls.last_complete_at,ls.last_authenticated_at INTO inv
      FROM sport_center.gym_x904_lan_users u
      JOIN sport_center.gym_x904_lan_state ls
        ON ls.device_serial=u.device_serial AND ls.last_snapshot_id=u.last_seen_snapshot
      WHERE u.device_serial='TDBD234200545' AND u.user_pin=c.user_pin;
      IF NOT FOUND OR inv.device_role<>0
         OR inv.device_uid<>(c.payload->>'expectedUid')::integer
         OR inv.device_uid NOT BETWEEN 1 AND 65534
         OR inv.display_name IS DISTINCT FROM c.payload->>'expectedName'
         OR inv.last_seen_at<first_snapshot.observed_at OR inv.last_seen_at>evaluated_at
         OR inv.last_complete_at<inv.last_seen_at OR inv.last_complete_at>evaluated_at
         OR inv.last_authenticated_at<first_snapshot.observed_at THEN RETURN false; END IF;

      SELECT snapshot_id,observed_at,user_count,users INTO latest
      FROM sport_center.gym_x904_access_snapshots
      WHERE device_serial='TDBD234200545' ORDER BY snapshot_id DESC LIMIT 1;
      IF NOT FOUND OR latest.snapshot_id<first_id
         OR latest.observed_at<=c.completed_at
         OR latest.observed_at<evaluated_at-interval '5 minutes'
         OR latest.observed_at>evaluated_at THEN RETURN false; END IF;
      prior_time:=NULL;
      FOR history_row IN
        SELECT snapshot_id,observed_at,user_count,users
        FROM sport_center.gym_x904_access_snapshots
        WHERE device_serial='TDBD234200545' AND snapshot_id BETWEEN first_id AND latest.snapshot_id
        ORDER BY snapshot_id
      LOOP
        IF jsonb_typeof(history_row.users) IS DISTINCT FROM 'array'
           OR history_row.user_count<=0 OR history_row.observed_at>evaluated_at
           OR (prior_time IS NOT NULL AND (history_row.observed_at<=prior_time
               OR history_row.observed_at-prior_time>interval '10 minutes')) THEN RETURN false; END IF;
        IF jsonb_array_length(history_row.users)<>history_row.user_count
           OR (SELECT count(*) FROM jsonb_array_elements(history_row.users) x(v)
               WHERE v->>'pin'=c.user_pin)<>1
           OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(history_row.users) x(v)
               WHERE v->>'pin'=c.user_pin AND v->>'name'=c.payload->>'expectedName'
                 AND v->>'role'='0' AND v->>'enabled'='true'
                 AND (history_row.observed_at<=c.completed_at OR v->>'group'='2'))
           THEN RETURN false; END IF;
        prior_time:=history_row.observed_at;
      END LOOP;

      IF EXISTS (SELECT 1 FROM sport_center.gym_x904_member_mapping
          WHERE device_serial='TDBD234200545' AND user_pin=c.user_pin)
         OR EXISTS (SELECT 1 FROM sport_center.x904_nonmember_daily_access
          WHERE device_serial='TDBD234200545' AND user_pin=c.user_pin)
         OR EXISTS (SELECT 1 FROM sport_center.x904_user_commands
          WHERE device_serial='TDBD234200545' AND user_pin=c.user_pin AND command_id<>c.command_id
            AND (state IN ('queued','claimed') OR created_at>=first_snapshot.observed_at))
         OR EXISTS (SELECT 1 FROM sport_center.gym_x904_lan_users u
          JOIN sport_center.gym_x904_lan_state ls
            ON ls.device_serial=u.device_serial AND ls.last_snapshot_id=u.last_seen_snapshot
          WHERE u.device_serial='TDBD234200545' AND u.user_pin<>c.user_pin
            AND (u.device_uid=inv.device_uid OR
              upper(regexp_replace(btrim(u.display_name),'[[:space:]]+',' ','g'))=
              upper(regexp_replace(btrim(inv.display_name),'[[:space:]]+',' ','g'))))
         OR EXISTS (SELECT 1 FROM sport_center.x904_verified_nonmember_identities r
          WHERE r.device_serial='TDBD234200545' AND r.user_pin<>c.user_pin
            AND (r.device_uid=inv.device_uid OR
              upper(regexp_replace(btrim(r.display_name),'[[:space:]]+',' ','g'))=
              upper(regexp_replace(btrim(inv.display_name),'[[:space:]]+',' ','g'))))
         THEN RETURN false; END IF;

      UPDATE sport_center.x904_verified_nonmember_identities
      SET device_uid=inv.device_uid,display_name=inv.display_name,verification_state='verified',
          verified_by='system:auto-reenrolled-role0',verified_at=clock_timestamp(),
          revoked_at=NULL,updated_at=clock_timestamp()
      WHERE device_serial='TDBD234200545' AND user_pin=c.user_pin
        AND device_uid=previous_identity.device_uid AND display_name=previous_identity.display_name
        AND verification_state='verified' AND revoked_at IS NULL
        AND updated_at=previous_identity.updated_at
      RETURNING * INTO replacement_identity;
      GET DIAGNOSTICS changed_count=ROW_COUNT;
      IF changed_count<>1 THEN RAISE EXCEPTION 'X904_REENROLLMENT_UPDATE_COUNT'; END IF;

      INSERT INTO sport_center.audit_logs
        (user_id,user_name,user_role,action,entity,"before","after")
      VALUES (NULL,'X904 AUTOMATION SERVICE','system','x904_nonmember_identity_reenrolled',
        'x904_verified_nonmember_identities',to_jsonb(previous_identity),
        jsonb_build_object('identity',to_jsonb(replacement_identity),
          'command_id',c.command_id,'requested_by',c.requested_by,
          'old_presence_snapshot_id',prior_present.snapshot_id,
          'absence_snapshot_ids',to_jsonb(absence_ids),
          'previous_snapshot_id',previous_id,'observed_snapshot_id',first_id,
          'latest_snapshot_id',latest.snapshot_id,'command_completed_at',c.completed_at));
      RETURN true;
    EXCEPTION WHEN lock_not_available THEN
      -- Locks acquired inside this subtransaction are released. A later worker
      -- tick can retry; audit and data failures are deliberately not swallowed.
      RETURN false;
    END;
  END IF;

  INSERT INTO sport_center.x904_verified_nonmember_identities
    (device_serial,user_pin,device_uid,display_name,verification_state,verified_by,verified_at)
  VALUES ('TDBD234200545',c.user_pin,inv.device_uid,inv.display_name,'verified',
          'system:auto-new-role0',now())
  ON CONFLICT (device_serial,user_pin) DO UPDATE
    SET device_uid=EXCLUDED.device_uid,
        display_name=EXCLUDED.display_name,
        verification_state='verified',
        verified_by='system:auto-new-role0',
        verified_at=COALESCE(sport_center.x904_verified_nonmember_identities.verified_at,now()),
        revoked_at=NULL,
        updated_at=now()
    WHERE sport_center.x904_verified_nonmember_identities.verification_state='review_required'
      AND sport_center.x904_verified_nonmember_identities.revoked_at IS NULL
      AND sport_center.x904_verified_nonmember_identities.device_uid=EXCLUDED.device_uid
      AND sport_center.x904_verified_nonmember_identities.display_name=EXCLUDED.display_name
  RETURNING user_pin INTO inserted_pin;

  IF inserted_pin IS NOT NULL THEN RETURN true; END IF;
  RETURN EXISTS (SELECT 1 FROM sport_center.x904_verified_nonmember_identities r
    WHERE r.device_serial='TDBD234200545' AND r.user_pin=c.user_pin
      AND r.device_uid=inv.device_uid AND r.display_name=inv.display_name
      AND r.verification_state='verified' AND r.revoked_at IS NULL);
END;
$function$;
