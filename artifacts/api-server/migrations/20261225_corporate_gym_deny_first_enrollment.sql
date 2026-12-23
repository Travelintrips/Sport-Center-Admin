-- Candidate only. Enrollment uses the existing X904 queue and trusted ACK,
-- without creating a fictitious regular member/payment. No actual device writes.
BEGIN;
CREATE TABLE sport_center.corporate_gym_new_enrollments(
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 contract_id integer NOT NULL REFERENCES sport_center.corporate_gym_contract_drafts(id) ON DELETE RESTRICT,
 roster_id integer UNIQUE REFERENCES sport_center.corporate_gym_roster_drafts(id) ON DELETE RESTRICT,
 replacement_id integer UNIQUE REFERENCES sport_center.corporate_gym_replacement_requests(id) ON DELETE RESTRICT,
 device_serial text NOT NULL CHECK(device_serial='TDBD234200545'),
 user_pin text NOT NULL CHECK(user_pin ~ '^[1-9][0-9]{2}$'),
 expected_name text NOT NULL CHECK(expected_name ~ '^[A-Za-z0-9 ._-]{2,24}$'),
 command_id uuid NOT NULL UNIQUE REFERENCES sport_center.x904_user_commands(command_id) ON DELETE RESTRICT,
 requested_by integer NOT NULL REFERENCES sport_center.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(device_serial,user_pin),
 CHECK((roster_id IS NULL)<>(replacement_id IS NULL))
);
ALTER TABLE sport_center.corporate_gym_new_enrollments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sport_center.corporate_gym_new_enrollments FROM PUBLIC,anon,authenticated,sport_center_app;
GRANT SELECT,INSERT ON sport_center.corporate_gym_new_enrollments TO sport_center_app;
GRANT USAGE ON SEQUENCE sport_center.corporate_gym_new_enrollments_id_seq TO sport_center_app;
CREATE POLICY cg_enrollment_read ON sport_center.corporate_gym_new_enrollments FOR SELECT TO sport_center_app USING(true);
CREATE POLICY cg_enrollment_insert ON sport_center.corporate_gym_new_enrollments FOR INSERT TO sport_center_app WITH CHECK(true);
ALTER TABLE sport_center.corporate_gym_device_assignments ALTER COLUMN membership_id DROP NOT NULL,
 ADD COLUMN new_enrollment_id integer UNIQUE REFERENCES sport_center.corporate_gym_new_enrollments(id) ON DELETE RESTRICT,
 ADD CONSTRAINT cg_assignment_identity CHECK((membership_id IS NULL)<>(new_enrollment_id IS NULL));
-- Prevent accidental ordinary renewal or manual group write for reserved
-- corporate credentials. Existing queue result/ACK updates remain untouched.
CREATE FUNCTION sport_center.guard_corporate_gym_reserved_pin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sport_center AS $cg_guard$
BEGIN
 IF TG_TABLE_NAME='x904_user_commands' THEN
   IF EXISTS(SELECT 1 FROM sport_center.corporate_gym_new_enrollments WHERE device_serial=NEW.device_serial AND user_pin=NEW.user_pin)
     OR EXISTS(SELECT 1 FROM sport_center.corporate_gym_device_assignments WHERE device_serial=NEW.device_serial AND user_pin=NEW.user_pin) THEN
      IF NEW.command_type NOT IN('SUSPEND_USER','ACTIVATE_USER') OR NEW.payload->>'source' IS DISTINCT FROM 'CORPORATE_GYM_CONTRACT'
       OR NOT EXISTS(SELECT 1 FROM sport_center.corporate_gym_device_assignments a WHERE a.device_serial=NEW.device_serial AND a.user_pin=NEW.user_pin
            AND a.roster_id::text=NEW.payload->>'rosterId' AND a.device_uid::text=NEW.payload->>'expectedUid' AND a.device_name=NEW.payload->>'expectedName')
      THEN RAISE EXCEPTION 'CG_PIN_RESERVED_FOR_CORPORATE' USING ERRCODE='23514'; END IF;
   END IF;
 ELSIF TG_TABLE_NAME='gym_x904_member_mapping' THEN
   IF EXISTS(SELECT 1 FROM sport_center.corporate_gym_new_enrollments WHERE device_serial=NEW.device_serial AND user_pin=NEW.user_pin)
   THEN RAISE EXCEPTION 'CG_PIN_RESERVED_FOR_CORPORATE' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='sport_membership_payments' THEN
   IF EXISTS(SELECT 1 FROM sport_center.corporate_gym_device_assignments WHERE membership_id=NEW.membership_id)
   THEN RAISE EXCEPTION 'CG_MEMBERSHIP_BILLED_TO_COMPANY' USING ERRCODE='23514'; END IF;
 ELSE RAISE EXCEPTION 'CG_UNEXPECTED_TRIGGER_TABLE'; END IF;
 RETURN NEW;
END $cg_guard$;
REVOKE ALL ON FUNCTION sport_center.guard_corporate_gym_reserved_pin() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER cg_queue_pin_guard BEFORE INSERT ON sport_center.x904_user_commands
 FOR EACH ROW EXECUTE FUNCTION sport_center.guard_corporate_gym_reserved_pin();
CREATE TRIGGER cg_mapping_pin_guard BEFORE INSERT OR UPDATE OF user_pin,device_serial ON sport_center.gym_x904_member_mapping
 FOR EACH ROW EXECUTE FUNCTION sport_center.guard_corporate_gym_reserved_pin();
CREATE TRIGGER cg_regular_payment_guard BEFORE INSERT ON sport_center.sport_membership_payments
 FOR EACH ROW EXECUTE FUNCTION sport_center.guard_corporate_gym_reserved_pin();
COMMIT;
