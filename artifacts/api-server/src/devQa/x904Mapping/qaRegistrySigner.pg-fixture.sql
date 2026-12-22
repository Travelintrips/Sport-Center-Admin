-- disposable test only, intentionally synthetic rows and role.
CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA sport_center;
SET search_path=sport_center,pg_catalog;
CREATE TABLE gym_x904_access_snapshots(device_serial text,observed_at timestamptz,user_count integer,users jsonb);
CREATE TABLE gym_x904_lan_users(device_serial text,user_pin text,device_uid bigint,display_name text,device_role integer);
CREATE TABLE x904_verified_nonmember_identities(device_serial text,user_pin text,device_uid bigint,display_name text,verification_state text,revoked_at timestamptz);
CREATE TABLE gym_x904_member_mapping(device_serial text,user_pin text);
CREATE TABLE gym_memberships(name text); CREATE TABLE sport_memberships(name text); CREATE TABLE sport_center_memberships(name text);
CREATE TABLE sport_customers(name text); CREATE TABLE sport_bookings(customer_name text,booked_for_name text,booker_name text);
CREATE TABLE x904_nonmember_daily_access(device_serial text,user_pin text,device_uid bigint,verified_name text);
CREATE TABLE gym_vis_card_reservations(device_serial text,user_pin text,device_uid bigint,card_code text);
CREATE TABLE x904_user_commands(device_serial text,user_pin text,state text);
INSERT INTO gym_x904_access_snapshots VALUES('TDBD234200545',clock_timestamp(),2,'[{"pin":"fixture-pin-a","name":"QA-X904-PIN","role":0,"group":2,"enabled":true},{"pin":"fixture-pin-b","name":"QA-X904-VIS","role":0,"group":2,"enabled":true}]');
INSERT INTO gym_x904_lan_users VALUES('TDBD234200545','fixture-pin-a',101,'QA-X904-PIN',0),('TDBD234200545','fixture-pin-b',102,'QA-X904-VIS',0);
INSERT INTO x904_verified_nonmember_identities VALUES('TDBD234200545','fixture-pin-a',101,'QA-X904-PIN','verified',null),('TDBD234200545','fixture-pin-b',102,'QA-X904-VIS','verified',null);
CREATE ROLE fixture_registry_read_only LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA sport_center,extensions TO fixture_registry_read_only;
GRANT SELECT ON ALL TABLES IN SCHEMA sport_center TO fixture_registry_read_only;
