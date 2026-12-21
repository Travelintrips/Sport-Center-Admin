\set ON_ERROR_STOP on
DO $$ BEGIN
 IF current_database()<>'x904_qa_mapping_fixture' OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspname IN ('sport_center','qa_mapping_fixture')) THEN
  RAISE EXCEPTION 'DISPOSABLE_MAPPING_FIXTURE_REQUIRED';
 END IF;
END $$;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE sport_center_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
CREATE ROLE qa_mapping_verifier_fixture LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
CREATE ROLE qa_mapping_selector_fixture LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;
REVOKE ALL ON DATABASE x904_qa_mapping_fixture FROM PUBLIC;
GRANT CONNECT ON DATABASE x904_qa_mapping_fixture TO sport_center_app,qa_mapping_verifier_fixture,qa_mapping_selector_fixture;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA sport_center;
CREATE TABLE sport_center.sport_bookings(id integer PRIMARY KEY);
CREATE TABLE sport_center.sport_payments(id integer PRIMARY KEY);
INSERT INTO sport_center.sport_bookings VALUES(1);
INSERT INTO sport_center.sport_payments VALUES(1);
-- The remote isolated test inserts exact upstream 20261106_gym_vis_card_reservations.sql after this bootstrap.
-- No operational PINs are copied into the local artifact or printed; the migration is fetched by exact HEAD when reproducing.
