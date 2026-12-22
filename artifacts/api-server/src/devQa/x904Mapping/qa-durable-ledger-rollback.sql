-- Explicit rollback of empty private namespace only. Refuses any recorded evidence/cases.
BEGIN;
SET LOCAL lock_timeout='2s';
GRANT sc_qa_x904_owner TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;
SET LOCAL ROLE sc_qa_x904_owner;
DO $$ BEGIN
 IF current_database() NOT IN ('x904_qa_durable_fixture','postgres') OR (current_database()='postgres' AND current_setting('scqa.install_target',true) IS DISTINCT FROM 'CST-DEV_QA_ONLY') THEN RAISE EXCEPTION 'EXPLICIT_TARGET_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM sc_x904_qa.evidence) OR EXISTS(SELECT 1 FROM sc_x904_qa.booking_case) THEN RAISE EXCEPTION 'NONEMPTY_LEDGER_PRESERVE_HISTORY'; END IF;
END $$;
DROP FUNCTION sc_x904_qa.aggregate_status();
DROP FUNCTION sc_x904_qa.close_case(uuid);
DROP FUNCTION sc_x904_qa.admit_case(uuid,uuid,text,text,text,text,text);
DROP FUNCTION sc_x904_qa.publish_evidence(uuid,timestamptz,text,text,text,text,text);
DROP TABLE sc_x904_qa.booking_case;
DROP TABLE sc_x904_qa.evidence;
DROP SCHEMA sc_x904_qa;
RESET ROLE;
GRANT sc_qa_x904_owner TO CURRENT_USER WITH SET FALSE, INHERIT FALSE;
DROP ROLE sc_qa_x904_auditor,sc_qa_x904_writer,sc_qa_x904_evidence,sc_qa_x904_owner;
COMMIT;
