-- DEV-only hosted QA local PostgreSQL, never CST-DEV/PROD or the normal app.
-- Run as the initial administrator of a NEW isolated QA-only database.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'x904_qa_hosted' OR to_regnamespace('sport_center') IS NOT NULL OR to_regnamespace('sc_x904_qa') IS NOT NULL OR to_regnamespace('sc_x904_hosted_qa') IS NOT NULL THEN RAISE EXCEPTION 'ISOLATED_HOSTED_QA_REQUIRED'; END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname IN ('sc_hosted_qa_owner','sc_hosted_qa_actor')) THEN RAISE EXCEPTION 'QA_ROLE_ALREADY_EXISTS'; END IF;
END $$;
CREATE ROLE sc_hosted_qa_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE sc_hosted_qa_actor LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;
REVOKE ALL ON DATABASE x904_qa_hosted FROM PUBLIC;
GRANT CONNECT ON DATABASE x904_qa_hosted TO sc_hosted_qa_actor;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA sc_x904_hosted_qa AUTHORIZATION sc_hosted_qa_owner;
SET LOCAL ROLE sc_hosted_qa_owner;
REVOKE ALL ON SCHEMA sc_x904_hosted_qa FROM PUBLIC;
CREATE TABLE sc_x904_hosted_qa.booking(
 case_ref uuid PRIMARY KEY,
 flow text NOT NULL UNIQUE CHECK(flow IN ('ADMIN_PIN','LAPANGAN_PIN','MANDIRI_PIN','ADMIN_VIS','LAPANGAN_VIS','MANDIRI_VIS')),
 kind text NOT NULL CHECK(kind IN ('PIN','VIS') AND right(flow,length(kind)+1)='_'||kind),
 slot text NOT NULL CHECK(slot='QA-X904-'||kind),
 alias_ref uuid NOT NULL,
 pair_digest text NOT NULL CHECK(pair_digest ~ '^[a-f0-9]{64}$'),
 proof_digest text NOT NULL CHECK(proof_digest ~ '^[a-f0-9]{64}$'),
 booking_ref text NOT NULL UNIQUE CHECK(booking_ref='QA_BOOKING:'||case_ref),
 status text NOT NULL DEFAULT 'QA_SYNTHETIC_CONFIRMED' CHECK(status='QA_SYNTHETIC_CONFIRMED'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE sc_x904_hosted_qa.payment(
 case_ref uuid PRIMARY KEY REFERENCES sc_x904_hosted_qa.booking(case_ref),
 payment_ref text NOT NULL UNIQUE CHECK(payment_ref='QA_PAYMENT:'||case_ref),
 amount integer NOT NULL CHECK(amount=30000),
 status text NOT NULL CHECK(status='QA_SYNTHETIC_CONFIRMED'),
 real_money boolean NOT NULL DEFAULT false CHECK(NOT real_money)
);
CREATE TABLE sc_x904_hosted_qa.grant_marker(
 case_ref uuid PRIMARY KEY REFERENCES sc_x904_hosted_qa.booking(case_ref),
 grant_ref text NOT NULL UNIQUE CHECK(grant_ref='QA_GRANT:'||case_ref),
 status text NOT NULL CHECK(status='QA_PENDING_NO_ACCESS'),
 device_command boolean NOT NULL DEFAULT false CHECK(NOT device_command)
);
ALTER TABLE sc_x904_hosted_qa.booking ENABLE ROW LEVEL SECURITY;
ALTER TABLE sc_x904_hosted_qa.booking FORCE ROW LEVEL SECURITY;
ALTER TABLE sc_x904_hosted_qa.payment ENABLE ROW LEVEL SECURITY;
ALTER TABLE sc_x904_hosted_qa.payment FORCE ROW LEVEL SECURITY;
ALTER TABLE sc_x904_hosted_qa.grant_marker ENABLE ROW LEVEL SECURITY;
ALTER TABLE sc_x904_hosted_qa.grant_marker FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON sc_x904_hosted_qa.booking TO sc_hosted_qa_owner USING(true) WITH CHECK(true);
CREATE POLICY owner_only ON sc_x904_hosted_qa.payment TO sc_hosted_qa_owner USING(true) WITH CHECK(true);
CREATE POLICY owner_only ON sc_x904_hosted_qa.grant_marker TO sc_hosted_qa_owner USING(true) WITH CHECK(true);
REVOKE ALL ON ALL TABLES IN SCHEMA sc_x904_hosted_qa FROM PUBLIC,sc_hosted_qa_actor;
CREATE FUNCTION sc_x904_hosted_qa.record_case(p_case uuid,p_flow text,p_kind text,p_alias uuid,p_pair text,p_proof text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sc_x904_hosted_qa AS $$
BEGIN
 IF session_user<>'sc_hosted_qa_actor' OR current_database()<>'x904_qa_hosted' THEN RAISE EXCEPTION 'QA_ACTOR_REQUIRED'; END IF;
 INSERT INTO sc_x904_hosted_qa.booking(case_ref,flow,kind,slot,alias_ref,pair_digest,proof_digest,booking_ref)
 VALUES(p_case,p_flow,p_kind,'QA-X904-'||p_kind,p_alias,p_pair,p_proof,'QA_BOOKING:'||p_case);
 INSERT INTO sc_x904_hosted_qa.payment(case_ref,payment_ref,amount,status) VALUES(p_case,'QA_PAYMENT:'||p_case,30000,'QA_SYNTHETIC_CONFIRMED');
 INSERT INTO sc_x904_hosted_qa.grant_marker(case_ref,grant_ref,status) VALUES(p_case,'QA_GRANT:'||p_case,'QA_PENDING_NO_ACCESS');
 RETURN p_case;
END $$;
CREATE FUNCTION sc_x904_hosted_qa.status()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sc_x904_hosted_qa AS $$
BEGIN
 IF session_user<>'sc_hosted_qa_actor' OR current_database()<>'x904_qa_hosted' THEN RAISE EXCEPTION 'QA_ACTOR_REQUIRED'; END IF;
 RETURN jsonb_build_object('bookings',(SELECT count(*) FROM sc_x904_hosted_qa.booking),'payments',(SELECT count(*) FROM sc_x904_hosted_qa.payment),'grantMarkers',(SELECT count(*) FROM sc_x904_hosted_qa.grant_marker),'flows',(SELECT COALESCE(jsonb_agg(flow ORDER BY flow),'[]'::jsonb) FROM sc_x904_hosted_qa.booking),'physicalCommands',0,'realMoney',false);
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sc_x904_hosted_qa FROM PUBLIC;
GRANT USAGE ON SCHEMA sc_x904_hosted_qa TO sc_hosted_qa_actor;
GRANT EXECUTE ON FUNCTION sc_x904_hosted_qa.record_case(uuid,text,text,uuid,text,text),sc_x904_hosted_qa.status() TO sc_hosted_qa_actor;
RESET ROLE;
COMMIT;
