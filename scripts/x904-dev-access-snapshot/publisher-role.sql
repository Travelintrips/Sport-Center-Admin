-- Apply only to CST-DEV project xssrfshdrtdfupgqwfdw, using an administrator.
-- This creates a NOLOGIN machine identity. Protected credential provisioning
-- and LOGIN activation are separate operational steps, never committed secrets.
BEGIN;

DO $preconditions$
BEGIN
  IF to_regprocedure('sport_center.x904_publish_access_snapshot(jsonb,integer)') IS NULL THEN
    RAISE EXCEPTION 'EXISTING_PUBLISH_CONTRACT_REQUIRED';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'x904_vmsc_evidence_login') THEN
    RAISE EXCEPTION 'EXISTING_ROLE_REQUIRES_REVIEW';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'x904_dev_evidence') THEN
    RAISE EXCEPTION 'EXISTING_SCHEMA_REQUIRES_REVIEW';
  END IF;
END $preconditions$;

CREATE ROLE x904_vmsc_evidence_login NOLOGIN NOINHERIT NOSUPERUSER
  NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
CREATE SCHEMA x904_dev_evidence AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA x904_dev_evidence FROM PUBLIC;
GRANT USAGE ON SCHEMA x904_dev_evidence TO x904_vmsc_evidence_login;

CREATE FUNCTION x904_dev_evidence.publish_access_snapshot(
  p_users jsonb, p_count integer, p_observed_at timestamptz
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $body$
DECLARE v_id bigint; v_row jsonb; v_updated integer;
BEGIN
  IF session_user <> 'x904_vmsc_evidence_login' THEN
    RAISE EXCEPTION 'ACCESS_DENIED' USING ERRCODE = '42501';
  END IF;
  IF p_observed_at IS NULL OR p_observed_at < clock_timestamp() - interval '120 seconds'
     OR p_observed_at > clock_timestamp() + interval '10 seconds' THEN
    RAISE EXCEPTION 'OBSERVATION_NOT_FRESH' USING ERRCODE = '22023';
  END IF;
  IF p_count IS NULL OR p_count NOT BETWEEN 1 AND 2000
     OR jsonb_typeof(p_users) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_users) <> p_count THEN
    RAISE EXCEPTION 'INVALID_SNAPSHOT' USING ERRCODE = '22023';
  END IF;
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_users) LOOP
    IF jsonb_typeof(v_row) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'INVALID_USER_ROW' USING ERRCODE = '22023';
    END IF;
    IF NOT (v_row ?& ARRAY['pin','name','role','group','enabled'])
       OR (SELECT count(*) FROM jsonb_object_keys(v_row)) <> 5
       OR jsonb_typeof(v_row->'pin') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_row->'name') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_row->'role') IS DISTINCT FROM 'number'
       OR jsonb_typeof(v_row->'group') IS DISTINCT FROM 'number'
       OR jsonb_typeof(v_row->'enabled') IS DISTINCT FROM 'boolean'
       OR v_row->>'pin' !~ '^[0-9]{1,8}$'
       OR v_row->>'name' !~ '^[A-Za-z0-9 ._-]{0,24}$'
       OR v_row->>'role' !~ '^([0-9]|1[0-5])$'
       OR v_row->>'group' !~ '^([0-9]|[1-9][0-9])$' THEN
      RAISE EXCEPTION 'INVALID_USER_ROW' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  v_id := sport_center.x904_publish_access_snapshot(p_users, p_count);
  UPDATE sport_center.gym_x904_access_snapshots
    SET observed_at = p_observed_at
    WHERE snapshot_id = v_id AND device_serial = 'TDBD234200545';
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    RAISE EXCEPTION 'PUBLISHED_SNAPSHOT_IDENTITY_MISMATCH';
  END IF;
  RETURN v_id;
END $body$;
ALTER FUNCTION x904_dev_evidence.publish_access_snapshot(jsonb,integer,timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION x904_dev_evidence.publish_access_snapshot(jsonb,integer,timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION x904_dev_evidence.publish_access_snapshot(jsonb,integer,timestamp with time zone)
  TO x904_vmsc_evidence_login;

ALTER ROLE x904_vmsc_evidence_login SET statement_timeout = '20s';
ALTER ROLE x904_vmsc_evidence_login SET lock_timeout = '3s';
ALTER ROLE x904_vmsc_evidence_login SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE x904_vmsc_evidence_login SET search_path = pg_catalog, x904_dev_evidence;

DO $postconditions$
BEGIN
  IF has_schema_privilege('x904_vmsc_evidence_login','sport_center','USAGE') THEN
    RAISE EXCEPTION 'PUBLISHER_MUST_NOT_ACCESS_BUSINESS_SCHEMA';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
    WHERE r.rolname='x904_vmsc_evidence_login'
  ) THEN
    RAISE EXCEPTION 'PUBLISHER_MUST_NOT_HAVE_MEMBERSHIPS';
  END IF;
  IF NOT has_function_privilege(
    'x904_vmsc_evidence_login',
    'x904_dev_evidence.publish_access_snapshot(jsonb,integer,timestamp with time zone)','EXECUTE'
  ) THEN
    RAISE EXCEPTION 'PUBLISHER_WRAPPER_EXECUTE_REQUIRED';
  END IF;
END $postconditions$;

COMMENT ON SCHEMA x904_dev_evidence IS
  'CST-DEV X904 read-only device evidence publisher; no business schema access';
COMMENT ON FUNCTION x904_dev_evidence.publish_access_snapshot(jsonb,integer,timestamp with time zone) IS
  'Preserves the existing session_user-bound publish contract without exposing sport_center schema';
COMMIT;
