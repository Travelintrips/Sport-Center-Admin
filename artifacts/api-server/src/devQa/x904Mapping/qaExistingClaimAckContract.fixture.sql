-- Execute ONLY in disposable PostgreSQL database x904_refactor_fixture,
-- network none, synthetic rows. No operational DB/session, no physical command.
DO $$ BEGIN
 IF current_database()<>'x904_refactor_fixture' OR NOT EXISTS(SELECT FROM pg_namespace WHERE nspname='sport_center') THEN RAISE EXCEPTION 'FIXTURE_ONLY'; END IF;
END $$;
CREATE TEMP TABLE result_checks(name text PRIMARY KEY);
CREATE OR REPLACE FUNCTION pg_temp.check_ok(name text,ok boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FIXTURE_FAILED %',name; END IF; INSERT INTO result_checks VALUES(name); END $$;
CREATE OR REPLACE FUNCTION pg_temp.seed(kind text,slot text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE i uuid;
BEGIN INSERT INTO sport_center.x904_user_commands(device_serial,command_type,user_pin,payload,requested_by,idempotency_key)
 VALUES('TDBD234200545',kind,slot,jsonb_build_object('expectedUid',1234,'fixture',true),1,gen_random_uuid()::text) RETURNING command_id INTO i;RETURN i;END $$;
DO $$
DECLARE i uuid;j jsonb;token uuid; f text; a text; before_g int; after_g int; r boolean;
BEGIN
 FOREACH f IN ARRAY ARRAY['ADMIN_PIN','LAPANGAN_PIN','MANDIRI_PIN','ADMIN_VIS','LAPANGAN_VIS','MANDIRI_VIS'] LOOP
  FOREACH a IN ARRAY ARRAY['ACTIVATE_USER','SUSPEND_USER'] LOOP
   i:=pg_temp.seed(a,CASE WHEN f LIKE '%PIN' THEN '999001' ELSE '999002' END);
   j:=sport_center.x904_claim_user_command();token:=(j->>'leaseToken')::uuid;
   PERFORM pg_temp.check_ok(f||'_'||a||'_claim',(j->>'commandId')::uuid=i AND j->>'commandType'=a AND token IS NOT NULL AND (SELECT state='claimed' AND attempts=1 AND leased_until>now() FROM sport_center.x904_user_commands WHERE command_id=i));
   before_g:=CASE WHEN a='ACTIVATE_USER' THEN 2 ELSE 1 END;after_g:=3-before_g;
   r:=sport_center.x904_complete_group_command(i,token,true,1234,2,2,before_g,after_g,NULL);
   PERFORM pg_temp.check_ok(f||'_'||a||'_ack',r AND (SELECT state='completed' AND (result->>'readBackConfirmed')::boolean AND leased_until IS NULL FROM sport_center.x904_user_commands WHERE command_id=i));
   PERFORM pg_temp.check_ok(f||'_'||a||'_replay',NOT sport_center.x904_complete_group_command(i,token,true,1234,2,2,before_g,after_g,NULL));
  END LOOP;
 END LOOP;
 i:=pg_temp.seed('ACTIVATE_USER','999003');j:=sport_center.x904_claim_user_command();token:=(j->>'leaseToken')::uuid;
 PERFORM pg_temp.check_ok('wrong_lease_denied',NOT sport_center.x904_complete_group_command(i,gen_random_uuid(),true,1234,2,2,2,1,NULL));
 UPDATE sport_center.x904_user_commands SET leased_until=now()-interval '1 second' WHERE command_id=i;
 PERFORM pg_temp.check_ok('expired_lease_denied',NOT sport_center.x904_complete_group_command(i,token,true,1234,2,2,2,1,NULL));
 PERFORM pg_temp.check_ok('expired_not_reclaimed',sport_center.x904_claim_user_command() IS NULL AND (SELECT state='claimed' AND attempts=1 FROM sport_center.x904_user_commands WHERE command_id=i));
 i:=pg_temp.seed('ACTIVATE_USER','999004');j:=sport_center.x904_claim_user_command();token:=(j->>'leaseToken')::uuid;
 r:=sport_center.x904_complete_group_command(i,token,true,5555,2,2,2,1,NULL);
 PERFORM pg_temp.check_ok('wrong_uid_processed_not_pass',r AND (SELECT state='failed' AND NOT (result->>'readBackConfirmed')::boolean FROM sport_center.x904_user_commands WHERE command_id=i));
 i:=pg_temp.seed('SUSPEND_USER','999005');j:=sport_center.x904_claim_user_command();token:=(j->>'leaseToken')::uuid;
 r:=sport_center.x904_complete_group_command(i,token,true,1234,2,3,1,2,NULL);
 PERFORM pg_temp.check_ok('count_mismatch_processed_not_pass',r AND (SELECT state='failed' FROM sport_center.x904_user_commands WHERE command_id=i));
 i:=pg_temp.seed('ACTIVATE_USER','999006');j:=sport_center.x904_claim_user_command();token:=(j->>'leaseToken')::uuid;
 r:=sport_center.x904_complete_group_command(i,token,true,1234,2,2,1,1,NULL);
 -- Observed legacy compatibility caveat: same-group result is accepted by SQL.
 -- Strict QA wrapper MUST reject before ACK; this check is not physical PASS.
 PERFORM pg_temp.check_ok('legacy_noop_accepted_caveat',r AND (SELECT state='completed' FROM sport_center.x904_user_commands WHERE command_id=i));
 i:=pg_temp.seed('UPDATE_USER','999007');j:=sport_center.x904_claim_user_command();token:=(j->>'leaseToken')::uuid;
 PERFORM pg_temp.check_ok('group_endpoint_rejects_user',NOT sport_center.x904_complete_group_command(i,token,true,1234,2,2,2,1,NULL));
 r:=sport_center.x904_complete_user_command(i,token,true,1234,2,2,NULL);
 PERFORM pg_temp.check_ok('legacy_user_ack',r AND (SELECT state='completed' FROM sport_center.x904_user_commands WHERE command_id=i));
 i:=pg_temp.seed('ACTIVATE_USER','999008');j:=sport_center.x904_claim_user_command();token:=(j->>'leaseToken')::uuid;
 r:=sport_center.x904_complete_user_command(i,token,true,1234,2,2,NULL);
 PERFORM pg_temp.check_ok('wrong_endpoint_processed_failure_caveat',r AND (SELECT state='failed' FROM sport_center.x904_user_commands WHERE command_id=i));
 i:=pg_temp.seed('SUSPEND_USER','999009');
 BEGIN
  PERFORM pg_temp.seed('ACTIVATE_USER','999009');RAISE EXCEPTION 'DUPLICATE_NOT_REJECTED';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 PERFORM pg_temp.check_ok('one_active_per_identity',true);
 j:=sport_center.x904_claim_user_command();token:=(j->>'leaseToken')::uuid;
 r:=sport_center.x904_complete_group_command(i,token,false,NULL,NULL,NULL,NULL,NULL,'DEVICE_BUSY');
 PERFORM pg_temp.check_ok('known_failure_completion',r AND (SELECT state='failed' FROM sport_center.x904_user_commands WHERE command_id=i));
 PERFORM pg_temp.check_ok('no_queued_replay',sport_center.x904_claim_user_command() IS NULL);
END $$;
SELECT jsonb_build_object('result','EXACT_SQL_CONTRACT_FIXTURE_PASS','passed',count(*),'simulatedGroupTransitions',12,'actualDeviceCommands',0,'actualOperationalWrites',0,'legacyNoopCaveat',true,'wrongEndpointCaveat',true) FROM result_checks;
