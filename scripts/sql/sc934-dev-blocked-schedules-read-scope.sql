-- SC #934: explicit DEV-only provisioning proposal, NOT an automatic migration.
-- Requires independent DBA review, Owner authorization, and the established
-- managed administrator connection to the exact CST-DEV project.
-- The catalog checks below are additional safeguards, not project identity proof.
-- Do not execute against PROD, or using the booking runtime as administrator.
-- No grants to shared application/OTP roles or browser-facing roles.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

LOCK TABLE sport_center.blocked_schedules IN SHARE ROW EXCLUSIVE MODE;

DO $preflight$
DECLARE
  target_role oid;
  target_table oid;
  actual_columns text[];
BEGIN
  SELECT oid INTO target_role FROM pg_roles
  WHERE rolname = 'sc_booking_dev_writer'
    AND rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
    AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication;
  IF target_role IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'sport_center_app' AND NOT rolcanlogin
      AND NOT rolsuper AND NOT rolbypassrls
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'sc_booking_dev_737' AND rolcanlogin
      AND NOT rolsuper AND NOT rolbypassrls
  ) THEN
    RAISE EXCEPTION 'SC934_DEV_ROLE_BASELINE_REQUIRED';
  END IF;
  SELECT c.oid INTO target_table
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='sport_center' AND c.relname='blocked_schedules'
    AND c.relkind='r' AND c.relrowsecurity AND c.relowner<>target_role;
  IF target_table IS NULL THEN
    RAISE EXCEPTION 'SC934_RLS_TABLE_REQUIRED';
  END IF;
  SELECT array_agg(attname::text ORDER BY attnum) INTO actual_columns
  FROM pg_attribute WHERE attrelid=target_table AND attnum>0 AND NOT attisdropped;
  IF actual_columns IS DISTINCT FROM
    ARRAY['id','facility_id','date','start_time','end_time','reason','created_at']::text[]
    OR NOT has_schema_privilege(target_role,'sport_center','USAGE')
    OR EXISTS (SELECT 1 FROM pg_policy WHERE polrelid=target_table)
    OR has_table_privilege(target_role,target_table,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    OR has_any_column_privilege(target_role,target_table,'SELECT,INSERT,UPDATE,REFERENCES')
  THEN
    RAISE EXCEPTION 'SC934_REVIEW_BASELINE_CHANGED';
  END IF;
END
$preflight$;

-- Existing availability.ts selects exactly these seven columns. A column-level
-- grant does not automatically expose future columns. No grant option is given.
GRANT SELECT (id, facility_id, date, start_time, end_time, reason, created_at)
ON sport_center.blocked_schedules TO sc_booking_dev_writer;

-- The booking runtime is the backend that checks all Sport Center facility
-- blocks. Restrict visibility to its direct login; inherited membership alone
-- is not sufficient. Existing table RLS remains enabled.
CREATE POLICY sc934_booking_writer_schedule_read
ON sport_center.blocked_schedules
FOR SELECT TO sc_booking_dev_writer
USING (session_user = 'sc_booking_dev_writer'::name
       AND current_user = 'sc_booking_dev_writer'::name);

DO $postflight$
DECLARE
  target_role oid := 'sc_booking_dev_writer'::regrole;
  target_table oid := 'sport_center.blocked_schedules'::regclass;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class WHERE oid=target_table AND relrowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_policy WHERE polrelid=target_table
      AND polname='sc934_booking_writer_schedule_read'
      AND polcmd='r' AND polroles=ARRAY[target_role]::oid[]
      AND polwithcheck IS NULL
  ) OR EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid=target_table AND attnum>0 AND NOT attisdropped
      AND (NOT has_column_privilege(target_role,target_table,attnum,'SELECT')
           OR has_column_privilege(target_role,target_table,attnum,'SELECT WITH GRANT OPTION'))
  ) OR has_table_privilege(target_role,target_table,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    OR has_any_column_privilege(target_role,target_table,'INSERT,UPDATE,REFERENCES')
  THEN
    RAISE EXCEPTION 'SC934_READ_SCOPE_POSTCONDITION_FAILED';
  END IF;
END
$postflight$;

COMMIT;
