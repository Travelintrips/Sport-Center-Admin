\set ON_ERROR_STOP on
-- Separate QA-only namespace. Not a live migration; refuses every other database.
DO $$ BEGIN
 IF current_database()<>'x904_qa_mapping_fixture' OR NOT EXISTS(
  SELECT 1 FROM pg_constraint c JOIN pg_class t ON c.conrelid=t.oid JOIN pg_namespace n ON t.relnamespace=n.oid
  WHERE n.nspname='sport_center' AND t.relname='gym_vis_card_reservations' AND c.conname='gym_vis_res_card_pair_valid'
 ) THEN RAISE EXCEPTION 'SOURCE_CONSTRAINT_OR_DISPOSABLE_DB_REQUIRED'; END IF;
END $$;
CREATE SCHEMA qa_mapping_fixture;
REVOKE ALL ON SCHEMA qa_mapping_fixture FROM PUBLIC;
CREATE TABLE qa_mapping_fixture.slot(
 slot text PRIMARY KEY,
 identity_kind text NOT NULL,
 state text NOT NULL DEFAULT 'WAITING_MANUAL_SYNC' CHECK(state IN ('WAITING_MANUAL_SYNC','READY_FIXTURE')),
 identity_ref text UNIQUE CHECK(identity_ref IS NULL OR identity_ref ~ '^QA_FIXTURE_ID:[a-f0-9-]{36}$'),
 roster_digest text CHECK(roster_digest IS NULL OR roster_digest ~ '^[a-f0-9]{64}$'),
 observed_at timestamptz,
 CHECK((slot='QA-X904-PIN' AND identity_kind='PIN') OR (slot='QA-X904-VIS' AND identity_kind='VIS')),
 CHECK((state='WAITING_MANUAL_SYNC' AND identity_ref IS NULL AND roster_digest IS NULL AND observed_at IS NULL)
 OR (state='READY_FIXTURE' AND identity_ref IS NOT NULL AND roster_digest IS NOT NULL AND observed_at IS NOT NULL))
);
INSERT INTO qa_mapping_fixture.slot(slot,identity_kind) VALUES('QA-X904-PIN','PIN'),('QA-X904-VIS','VIS');
CREATE TABLE qa_mapping_fixture.source_guard(
 source_constraint_fingerprint text NOT NULL,
 original_reservations bigint NOT NULL
);
INSERT INTO qa_mapping_fixture.source_guard
SELECT md5(pg_get_constraintdef(c.oid)),(SELECT count(*) FROM sport_center.gym_vis_card_reservations)
FROM pg_constraint c JOIN pg_class t ON c.conrelid=t.oid JOIN pg_namespace n ON t.relnamespace=n.oid
WHERE n.nspname='sport_center' AND t.relname='gym_vis_card_reservations' AND c.conname='gym_vis_res_card_pair_valid';

CREATE FUNCTION qa_mapping_fixture.bind_pair(p_records jsonb)
 RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,qa_mapping_fixture AS $$
DECLARE x jsonb; expkind text; dt timestamptz; digest text; first_digest text; first_dt timestamptz;
  names text[]:=ARRAY[]::text[]; refs text[]:=ARRAY[]::text[];
BEGIN
 IF current_database()<>'x904_qa_mapping_fixture' OR session_user<>'qa_mapping_verifier_fixture' THEN RAISE EXCEPTION 'MAPPING_VERIFIER_REQUIRED'; END IF;
 IF NOT pg_try_advisory_xact_lock(95620261223::bigint) THEN RAISE EXCEPTION 'MAPPING_BUSY'; END IF;
 IF EXISTS(SELECT 1 FROM qa_mapping_fixture.slot WHERE state<>'WAITING_MANUAL_SYNC') THEN RAISE EXCEPTION 'MAPPING_ALREADY_BOUND'; END IF;
 IF jsonb_typeof(p_records) IS DISTINCT FROM 'array' OR jsonb_array_length(p_records)<>2 THEN RAISE EXCEPTION 'EXACT_TWO_RECORDS_REQUIRED'; END IF;
 FOR x IN SELECT * FROM jsonb_array_elements(p_records) LOOP
  IF jsonb_typeof(x)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(x))<>17 OR NOT (x ?& ARRAY['slot','kind','serial','identityRef','rosterDigest','observedAt','role','group','enabled','firstSeenAfterBaseline','ownerDesignation','exclusive','uniqueRosterMatch','custodyAttested','operationalPool','source','manualAtMachine']) THEN RAISE EXCEPTION 'MAPPING_SCHEMA_INVALID'; END IF;
  expkind:=CASE x->>'slot' WHEN 'QA-X904-PIN' THEN 'PIN' WHEN 'QA-X904-VIS' THEN 'VIS' ELSE NULL END;
  IF expkind IS NULL OR x->>'kind' IS DISTINCT FROM expkind OR x->>'serial' IS DISTINCT FROM 'TDBD234200545' THEN RAISE EXCEPTION 'SLOT_KIND_SERIAL_MISMATCH'; END IF;
  IF x->>'source' IS DISTINCT FROM 'SYNTHETIC_MANUAL_SYNC_FIXTURE' OR x->'manualAtMachine' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'FIXTURE_MANUAL_SYNC_ONLY'; END IF;
  IF x->'role' IS DISTINCT FROM '0'::jsonb OR x->'group' IS DISTINCT FROM '2'::jsonb OR x->'enabled' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'BASELINE_NOT_GROUP_TWO'; END IF;
  IF x->'ownerDesignation' IS DISTINCT FROM 'true'::jsonb OR x->'exclusive' IS DISTINCT FROM 'true'::jsonb OR x->'uniqueRosterMatch' IS DISTINCT FROM 'true'::jsonb OR x->'firstSeenAfterBaseline' IS DISTINCT FROM 'true'::jsonb OR x->'operationalPool' IS DISTINCT FROM 'false'::jsonb OR (expkind='VIS' AND x->'custodyAttested' IS DISTINCT FROM 'true'::jsonb) THEN RAISE EXCEPTION 'DEDICATED_QA_PROOF_REQUIRED'; END IF;
  IF coalesce(x->>'identityRef','') !~ '^QA_FIXTURE_ID:[a-f0-9-]{36}$' OR coalesce(x->>'rosterDigest','') !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'OPAQUE_FIXTURE_REFERENCE_REQUIRED'; END IF;
  dt:=(x->>'observedAt')::timestamptz;digest:=x->>'rosterDigest';
  IF dt IS NULL OR dt>clock_timestamp() OR dt<clock_timestamp()-interval '5 minutes' THEN RAISE EXCEPTION 'SNAPSHOT_STALE'; END IF;
  IF first_dt IS NOT NULL AND (dt IS DISTINCT FROM first_dt OR digest IS DISTINCT FROM first_digest) THEN RAISE EXCEPTION 'SNAPSHOT_PAIR_MISMATCH'; END IF;
  IF (x->>'slot')=ANY(names) OR (x->>'identityRef')=ANY(refs) THEN RAISE EXCEPTION 'PAIR_NOT_DISTINCT'; END IF;
  names:=array_append(names,x->>'slot'); refs:=array_append(refs,x->>'identityRef');first_dt:=dt;first_digest:=digest;
 END LOOP;
 -- Both supplied records have passed; bind atomically. No partial mapping.
 FOR x IN SELECT * FROM jsonb_array_elements(p_records) LOOP
  UPDATE qa_mapping_fixture.slot SET state='READY_FIXTURE',identity_ref=x->>'identityRef',roster_digest=x->>'rosterDigest',observed_at=(x->>'observedAt')::timestamptz WHERE slot=x->>'slot';
 END LOOP;
 RETURN true;
END $$;
CREATE FUNCTION qa_mapping_fixture.resolve(p_scope text,p_flow text,p_kind text,p_case_ref text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,qa_mapping_fixture AS $$
DECLARE expkind text; v qa_mapping_fixture.slot%ROWTYPE;
BEGIN
 IF current_database()<>'x904_qa_mapping_fixture' OR session_user<>'qa_mapping_selector_fixture' THEN RAISE EXCEPTION 'MAPPING_SELECTOR_REQUIRED'; END IF;
 IF p_scope IS DISTINCT FROM 'DEV_QA_ISOLATED_FIXTURE' THEN RAISE EXCEPTION 'QA_SCOPE_REQUIRED'; END IF;
 expkind:=CASE WHEN p_flow IN ('ADMIN_PIN','LAPANGAN_PIN','MANDIRI_PIN') THEN 'PIN' WHEN p_flow IN ('ADMIN_VIS','LAPANGAN_VIS','MANDIRI_VIS') THEN 'VIS' ELSE NULL END;
 IF expkind IS NULL OR p_kind IS DISTINCT FROM expkind OR coalesce(p_case_ref,'') !~ '^QA_FIXTURE_BOOKING:[a-f0-9-]{36}$' THEN RAISE EXCEPTION 'FLOW_KIND_CASE_MISMATCH'; END IF;
 IF (SELECT count(*) FROM qa_mapping_fixture.slot WHERE state='READY_FIXTURE')<>2 THEN RAISE EXCEPTION 'WAITING_MANUAL_SYNC'; END IF;
 SELECT * INTO v FROM qa_mapping_fixture.slot WHERE identity_kind=expkind;
 IF v.observed_at IS NULL OR v.observed_at>clock_timestamp() OR v.observed_at<clock_timestamp()-interval '5 minutes' THEN RAISE EXCEPTION 'SNAPSHOT_STALE'; END IF;
 RETURN jsonb_build_object('scope','DEV_QA_ISOLATED_FIXTURE','flow',p_flow,'kind',expkind,'slot',v.slot,'identityRef',v.identity_ref,'caseRef',p_case_ref,'physicalCommandsEnabled',false,'operationalPool',false);
END $$;
CREATE FUNCTION qa_mapping_fixture.status() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,qa_mapping_fixture AS $$
BEGIN
 IF current_database()<>'x904_qa_mapping_fixture' OR session_user NOT IN ('qa_mapping_selector_fixture','qa_mapping_verifier_fixture') THEN RAISE EXCEPTION 'MAPPING_ROLE_REQUIRED'; END IF;
 RETURN jsonb_build_object('waiting',(SELECT count(*) FROM qa_mapping_fixture.slot WHERE state='WAITING_MANUAL_SYNC'),
 'fixtureReady',(SELECT count(*) FROM qa_mapping_fixture.slot WHERE state='READY_FIXTURE'),'physicalCommandsEnabled',false);
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA qa_mapping_fixture FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA qa_mapping_fixture FROM PUBLIC;
GRANT USAGE ON SCHEMA qa_mapping_fixture TO qa_mapping_verifier_fixture,qa_mapping_selector_fixture;
GRANT EXECUTE ON FUNCTION qa_mapping_fixture.bind_pair(jsonb),qa_mapping_fixture.status() TO qa_mapping_verifier_fixture;
GRANT EXECUTE ON FUNCTION qa_mapping_fixture.resolve(text,text,text,text),qa_mapping_fixture.status() TO qa_mapping_selector_fixture;
