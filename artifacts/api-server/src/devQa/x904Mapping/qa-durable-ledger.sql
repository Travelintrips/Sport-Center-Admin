-- Private QA namespace, installation only after independent DEV target/backup verification.
-- No operational table, trigger, command, network, or worker integration.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
DO $$ BEGIN
 IF current_database() NOT IN ('x904_qa_durable_fixture','postgres') THEN RAISE EXCEPTION 'WRONG_DATABASE'; END IF;
 IF current_database()='postgres' AND current_setting('scqa.install_target',true) IS DISTINCT FROM 'CST-DEV_QA_ONLY' THEN RAISE EXCEPTION 'EXPLICIT_TARGET_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='sc_x904_qa') OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('sc_qa_x904_owner','sc_qa_x904_evidence','sc_qa_x904_writer','sc_qa_x904_auditor')) THEN RAISE EXCEPTION 'PREEXISTING_QA_OBJECT'; END IF;
END $$;
CREATE ROLE sc_qa_x904_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
CREATE ROLE sc_qa_x904_evidence NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
CREATE ROLE sc_qa_x904_writer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
CREATE ROLE sc_qa_x904_auditor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
-- PostgreSQL 17 managed non-superuser creator has ADMIN but not SET by default.
GRANT sc_qa_x904_owner TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;
CREATE SCHEMA sc_x904_qa AUTHORIZATION sc_qa_x904_owner;
SET LOCAL ROLE sc_qa_x904_owner;
REVOKE ALL ON SCHEMA sc_x904_qa FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE sc_x904_qa.evidence (
 evidence_id uuid PRIMARY KEY,
 observed_at timestamptz NOT NULL,
 accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 roster_digest text NOT NULL CHECK(roster_digest ~ '^[a-f0-9]{64}$'),
 attestation_digest text NOT NULL UNIQUE CHECK(attestation_digest ~ '^[a-f0-9]{64}$'),
 pin_ref text NOT NULL CHECK(pin_ref ~ '^sha256:[a-f0-9]{64}$'),
 vis_ref text NOT NULL CHECK(vis_ref ~ '^sha256:[a-f0-9]{64}$' AND vis_ref<>pin_ref),
 source text NOT NULL CHECK(source IN ('FIXTURE_ATTESTATION','DEV_ATTESTATION'))
);
CREATE TABLE sc_x904_qa.booking_case (
 case_id uuid PRIMARY KEY,
 evidence_id uuid NOT NULL REFERENCES sc_x904_qa.evidence(evidence_id),
 flow text NOT NULL CHECK(flow IN ('ADMIN_PIN','LAPANGAN_PIN','MANDIRI_PIN','ADMIN_VIS','LAPANGAN_VIS','MANDIRI_VIS')),
 kind text NOT NULL CHECK(kind IN ('PIN','VIS') AND flow LIKE '%_'||kind),
 identity_ref text NOT NULL CHECK(identity_ref ~ '^sha256:[a-f0-9]{64}$'),
 booking_ref text NOT NULL UNIQUE CHECK(booking_ref ~ '^QA_BOOKING:[a-f0-9-]{36}$'),
 payment_ref text NOT NULL UNIQUE CHECK(payment_ref ~ '^QA_PAYMENT:[a-f0-9-]{36}$'),
 grant_ref text NOT NULL UNIQUE CHECK(grant_ref ~ '^QA_GRANT:[a-f0-9-]{36}$'),
 opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 closed_at timestamptz,
 CHECK(closed_at IS NULL OR closed_at>=opened_at)
);
CREATE UNIQUE INDEX qa_one_open_case_per_identity ON sc_x904_qa.booking_case(identity_ref) WHERE closed_at IS NULL;
ALTER TABLE sc_x904_qa.evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE sc_x904_qa.evidence FORCE ROW LEVEL SECURITY;
ALTER TABLE sc_x904_qa.booking_case ENABLE ROW LEVEL SECURITY;
ALTER TABLE sc_x904_qa.booking_case FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON sc_x904_qa.evidence TO sc_qa_x904_owner USING (true) WITH CHECK (true);
CREATE POLICY owner_only ON sc_x904_qa.booking_case TO sc_qa_x904_owner USING (true) WITH CHECK (true);
REVOKE ALL ON ALL TABLES IN SCHEMA sc_x904_qa FROM PUBLIC,anon,authenticated,service_role,sc_qa_x904_evidence,sc_qa_x904_writer,sc_qa_x904_auditor;
CREATE FUNCTION sc_x904_qa.publish_evidence(p_id uuid,p_observed timestamptz,p_roster text,p_attestation text,p_pin text,p_vis text,p_source text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sc_x904_qa AS $$
BEGIN
 IF session_user<>'sc_qa_x904_evidence' THEN RAISE EXCEPTION 'EVIDENCE_ROLE_REQUIRED'; END IF;
 IF p_observed IS NULL OR p_observed>clock_timestamp() OR p_observed<clock_timestamp()-interval '5 minutes' THEN RAISE EXCEPTION 'STALE_EVIDENCE'; END IF;
 IF p_source IS DISTINCT FROM (CASE WHEN current_database()='x904_qa_durable_fixture' THEN 'FIXTURE_ATTESTATION' ELSE 'DEV_ATTESTATION' END) THEN RAISE EXCEPTION 'SOURCE_SCOPE_MISMATCH'; END IF;
 PERFORM pg_advisory_xact_lock(95620261222);
 IF EXISTS(SELECT 1 FROM sc_x904_qa.evidence WHERE pin_ref IS DISTINCT FROM p_pin OR vis_ref IS DISTINCT FROM p_vis) THEN RAISE EXCEPTION 'IDENTITY_REBIND_PROHIBITED'; END IF;
 IF EXISTS(SELECT 1 FROM sc_x904_qa.evidence WHERE observed_at>=p_observed) THEN RAISE EXCEPTION 'NONMONOTONIC_EVIDENCE'; END IF;
 INSERT INTO sc_x904_qa.evidence(evidence_id,observed_at,roster_digest,attestation_digest,pin_ref,vis_ref,source) VALUES(p_id,p_observed,p_roster,p_attestation,p_pin,p_vis,p_source);
 RETURN p_id;
END $$;
CREATE FUNCTION sc_x904_qa.admit_case(p_case uuid,p_evidence uuid,p_flow text,p_kind text,p_booking text,p_payment text,p_grant text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sc_x904_qa AS $$
DECLARE e sc_x904_qa.evidence%ROWTYPE; ref text;
BEGIN
 IF session_user<>'sc_qa_x904_writer' THEN RAISE EXCEPTION 'CASE_ROLE_REQUIRED'; END IF;
 PERFORM pg_advisory_xact_lock(95620261222);
 SELECT * INTO e FROM sc_x904_qa.evidence ORDER BY observed_at DESC LIMIT 1;
 IF NOT FOUND OR e.evidence_id IS DISTINCT FROM p_evidence OR e.observed_at>clock_timestamp() OR e.observed_at<clock_timestamp()-interval '5 minutes' THEN RAISE EXCEPTION 'FRESH_CURRENT_EVIDENCE_REQUIRED'; END IF;
 IF p_kind NOT IN ('PIN','VIS') OR p_flow NOT IN ('ADMIN_PIN','LAPANGAN_PIN','MANDIRI_PIN','ADMIN_VIS','LAPANGAN_VIS','MANDIRI_VIS') OR right(p_flow,length(p_kind)+1)<>'_'||p_kind THEN RAISE EXCEPTION 'FLOW_KIND_MISMATCH'; END IF;
 ref:=CASE p_kind WHEN 'PIN' THEN e.pin_ref ELSE e.vis_ref END;
 INSERT INTO sc_x904_qa.booking_case(case_id,evidence_id,flow,kind,identity_ref,booking_ref,payment_ref,grant_ref) VALUES(p_case,p_evidence,p_flow,p_kind,ref,p_booking,p_payment,p_grant);
 RETURN p_case;
END $$;
CREATE FUNCTION sc_x904_qa.close_case(p_case uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sc_x904_qa AS $$
BEGIN
 IF session_user<>'sc_qa_x904_writer' THEN RAISE EXCEPTION 'CASE_ROLE_REQUIRED'; END IF;
 UPDATE sc_x904_qa.booking_case SET closed_at=clock_timestamp() WHERE case_id=p_case AND closed_at IS NULL;
 RETURN FOUND;
END $$;
CREATE FUNCTION sc_x904_qa.aggregate_status()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sc_x904_qa AS $$
BEGIN
 IF session_user NOT IN ('sc_qa_x904_auditor','sc_qa_x904_writer','sc_qa_x904_evidence') THEN RAISE EXCEPTION 'QA_ROLE_REQUIRED'; END IF;
 RETURN jsonb_build_object('evidenceCount',(SELECT count(*) FROM sc_x904_qa.evidence),'caseCount',(SELECT count(*) FROM sc_x904_qa.booking_case),'openCount',(SELECT count(*) FROM sc_x904_qa.booking_case WHERE closed_at IS NULL),'physicalCommandsEnabled',false,'physicalAcceptance',false,'operationalBookingWrites',false);
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sc_x904_qa FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA sc_x904_qa TO sc_qa_x904_evidence,sc_qa_x904_writer,sc_qa_x904_auditor;
GRANT EXECUTE ON FUNCTION sc_x904_qa.publish_evidence(uuid,timestamptz,text,text,text,text,text) TO sc_qa_x904_evidence;
GRANT EXECUTE ON FUNCTION sc_x904_qa.admit_case(uuid,uuid,text,text,text,text,text),sc_x904_qa.close_case(uuid) TO sc_qa_x904_writer;
GRANT EXECUTE ON FUNCTION sc_x904_qa.aggregate_status() TO sc_qa_x904_evidence,sc_qa_x904_writer,sc_qa_x904_auditor;
RESET ROLE;
-- Return the creator membership to dormant ADMIN-only (no SET or INHERIT).
GRANT sc_qa_x904_owner TO CURRENT_USER WITH SET FALSE, INHERIT FALSE;
COMMIT;
