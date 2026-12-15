\set ON_ERROR_STOP on
DO $$ BEGIN IF current_database()<>'bayu_delegation_policy_ci' THEN RAISE EXCEPTION 'BAYU_POLICY_QA_DATABASE_REQUIRED'; END IF; END $$;
-- Check that no pre-existing data, role, grant, or unrelated policy changed.
DO $$ BEGIN
 IF (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.approval_requests a) IS DISTINCT FROM (SELECT value FROM qa_v10_evidence.baseline WHERE kind='approvals') THEN RAISE EXCEPTION 'existing approvals changed'; END IF;
 IF (SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM public.bizportal_email_otp_codes o) IS DISTINCT FROM (SELECT value FROM qa_v10_evidence.baseline WHERE kind='otp') THEN RAISE EXCEPTION 'existing otp changed'; END IF;
 IF (SELECT jsonb_agg(to_jsonb(b) ORDER BY kind) FROM bayu_case_private_dev.principals b) IS DISTINCT FROM (SELECT value FROM qa_v10_evidence.baseline WHERE kind='principals') THEN RAISE EXCEPTION 'principals changed'; END IF;
 IF (SELECT jsonb_agg(jsonb_build_array(rolname,rolcanlogin,rolsuper,rolbypassrls,rolinherit,rolcreatedb,rolcreaterole,rolconnlimit) ORDER BY rolname) FROM pg_roles WHERE rolname IN('sc_bayu_case_review_dev','sc_bayu_review_login_dev','bayu_case_otp_qa','bayu_existing_booking_qa','bayu_existing_release_qa')) IS DISTINCT FROM (SELECT value FROM qa_v10_evidence.baseline WHERE kind='roles') THEN RAISE EXCEPTION 'role attributes changed'; END IF;
 IF (SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY roleid,member,grantor),'[]'::jsonb) FROM pg_auth_members m) IS DISTINCT FROM (SELECT value FROM qa_v10_evidence.baseline WHERE kind='memberships') THEN RAISE EXCEPTION 'memberships changed'; END IF;
 IF (SELECT jsonb_agg(to_jsonb(p) ORDER BY schemaname,tablename,policyname) FROM pg_policies p WHERE NOT(schemaname='public' AND tablename='approval_requests' AND 'sc_bayu_case_review_dev'=ANY(roles))) IS DISTINCT FROM (SELECT value FROM qa_v10_evidence.baseline WHERE kind='other_policies') THEN RAISE EXCEPTION 'other policy changed'; END IF;
 IF (SELECT jsonb_agg(jsonb_build_array(c.oid,c.relacl) ORDER BY c.oid) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','sport_center','bayu_case_private_dev') AND c.relkind IN ('r','S')) IS DISTINCT FROM (SELECT value FROM qa_v10_evidence.baseline WHERE kind='acl') THEN RAISE EXCEPTION 'table or sequence ACL changed'; END IF;
 IF (SELECT jsonb_agg(jsonb_build_array(a.attrelid,a.attnum,a.attacl) ORDER BY a.attrelid,a.attnum) FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','sport_center','bayu_case_private_dev') AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped) IS DISTINCT FROM (SELECT value FROM qa_v10_evidence.baseline WHERE kind='column_acl') THEN RAISE EXCEPTION 'column ACL changed'; END IF;
END $$;
SELECT 'BAYU_V10_BASELINE_DATA_ROLE_GRANTS_UNCHANGED=PASS';
-- Add permissive fixture witnesses to demonstrate the restrictive policy
-- still blocks unrelated requests even if another permissive policy exists.
CREATE POLICY qa_open_read ON public.approval_requests FOR SELECT TO PUBLIC USING (true);
CREATE POLICY qa_open_insert ON public.approval_requests FOR INSERT TO PUBLIC WITH CHECK (true);
SET ROLE sc_bayu_case_review_dev;
DO $$
DECLARE q jsonb; p jsonb; v jsonb; candidate_id text; proposal_id text; n integer:=0; rejected integer:=0;
BEGIN
 IF EXISTS(SELECT 1 FROM public.approval_requests WHERE company_id<>1 OR module<>'sport_center' OR doc_id<>80 OR doc_type='release_approval') THEN RAISE EXCEPTION 'restrictive read escaped case'; END IF;
 q:=jsonb_build_object('purpose','sc-bayu-80-projection-review-request-v10','requestOnly',true,'version','v10-candidate','candidateDigest',repeat('a',64),'parentSnapshotDigest',repeat('b',64),'caseId','SC-BAYU-80-20261214','companyId',1,'membershipId',80,'duplicateMembershipPaymentId',51,'octoberMembershipPaymentId',75,'preserveMembershipPaymentIds',jsonb_build_array(36,46,138),'duplicatePublicEntryId',33462,'preservePublicEntryId',33443,'draftPostingDate','2026-09-08','requiredDecisions',jsonb_build_array('DUPLICATE_NO_BANK_OUTFLOW','TAX_TREATMENT_AND_HISTORICAL_POSTING_PERIOD','AUTHORIZED_MIRROR_REVIEW_FINALIZATION','REPORT_PAIR_RECONCILIATION','DISTINCT_HISTORICAL_FLEET_PROJECTION_REVERSAL'),'executionAllowed',false,'financePostingAllowed',false,'ownerOtpVerified',false,'ownerOtpIssuanceEnabled',false,'cashOutflowAllowed',false,'novemberReceiptCreationAllowed',false);
 -- Negative metadata variants: invalid/extra keys, type coercion, changed
 -- identity/date/amount scope, wrong review decisions and any authority claim.
 FOR v IN SELECT value FROM jsonb_array_elements(jsonb_build_array(q-'requestOnly',q||'{"requestOnly":"true"}',q||'{"executionAllowed":true}',q||'{"ownerOtpVerified":true}',q||'{"ownerOtpIssuanceEnabled":true}',q||'{"financePostingAllowed":true}',q||'{"cashOutflowAllowed":true}',q||'{"novemberReceiptCreationAllowed":true}',q||'{"grantActive":false}',q||'{"version":"v9"}',q||'{"companyId":2}',q||'{"membershipId":81}',q||'{"duplicateMembershipPaymentId":75}',q||'{"octoberMembershipPaymentId":51}',q||'{"preserveMembershipPaymentIds":[36,46]}',q||'{"duplicatePublicEntryId":33443}',q||'{"preservePublicEntryId":33462}',q||'{"draftPostingDate":"2026-10-05"}',q||'{"requiredDecisions":[]}',q||jsonb_build_object('candidateDigest',repeat('b',64)),q||'{"parentSnapshotDigest":"not-a-digest"}',q||'{"reason":"extra"}')) LOOP
  n:=n+1;
  BEGIN INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approver_role,approval_type,metadata) VALUES(1,'sport_center','bayu_projection_review_request_v10',80,'SC-BAYU-80-20261214','qa-owner@example.invalid','pending','finance_approver','bayu_projection_review_request_v10',v); RAISE EXCEPTION 'invalid request metadata accepted %',n;
  EXCEPTION WHEN insufficient_privilege THEN rejected:=rejected+1; END;
 END LOOP;
 -- Row-level boundary variants (incl. pre-approved state).
 FOR v IN SELECT value FROM jsonb_array_elements('[{"company_id":2},{"doc_id":81},{"module":"bizportal"},{"doc_number":"wrong"},{"requested_by":"qa-reviewer@example.invalid"},{"status":"approved"},{"approver_role":"owner"},{"approval_type":"release_approval"},{"approved_by":"qa-owner@example.invalid"},{"decided_by":"qa-owner@example.invalid"}]'::jsonb) LOOP
  n:=n+1;
  BEGIN INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approver_role,approval_type,metadata,approved_by,decided_by)
   VALUES(coalesce((v->>'company_id')::int,1),coalesce(v->>'module','sport_center'),'bayu_projection_review_request_v10',coalesce((v->>'doc_id')::int,80),coalesce(v->>'doc_number','SC-BAYU-80-20261214'),coalesce(v->>'requested_by','qa-owner@example.invalid'),coalesce(v->>'status','pending'),coalesce(v->>'approver_role','finance_approver'),coalesce(v->>'approval_type','bayu_projection_review_request_v10'),q,v->>'approved_by',v->>'decided_by'); RAISE EXCEPTION 'invalid request header accepted %',n;
  EXCEPTION WHEN insufficient_privilege THEN rejected:=rejected+1; END;
 END LOOP;
 INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approver_role,approval_type,metadata) VALUES(1,'sport_center','bayu_projection_review_request_v10',80,'SC-BAYU-80-20261214','qa-owner@example.invalid','pending','finance_approver','bayu_projection_review_request_v10',q) RETURNING id::text INTO candidate_id;
 n:=n+1;
 BEGIN INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approver_role,approval_type,metadata) VALUES(1,'sport_center','bayu_projection_review_request_v10',80,'SC-BAYU-80-20261214','qa-owner@example.invalid','pending','finance_approver','bayu_projection_review_request_v10',q); RAISE EXCEPTION 'duplicate request accepted'; EXCEPTION WHEN unique_violation THEN rejected:=rejected+1; END;
 p:=jsonb_build_object('purpose','sc-bayu-80-projection-delegation-proposal-v10','proposalOnly',true,'version','v10-candidate','caseId','SC-BAYU-80-20261214','companyId',1,'membershipId',80,'requestId',candidate_id,'candidateDigest',repeat('a',64),'parentSnapshotDigest',repeat('b',64),'revision',repeat('c',40),'delegateSportCenterId','12','delegateGlobalId','102','scope','DEV_CASE_80_ONLY','permission','PROJECTION_DRAFT_ASSESSMENT_ONLY','maxGrantSeconds',1800,'contextDigest',repeat('d',64),'grantActive',false,'otpIssuanceAllowed',false,'executionAllowed',false,'financePostingAllowed',false,'ownerOtpVerified',false,'ownerOtpIssuanceEnabled',false,'cashOutflowAllowed',false,'novemberReceiptCreationAllowed',false);
 FOR v IN SELECT value FROM jsonb_array_elements(jsonb_build_array(p-'proposalOnly',p||'{"proposalOnly":"true"}',p||'{"grantActive":true}',p||'{"otpIssuanceAllowed":true}',p||'{"ownerOtpVerified":true}',p||'{"ownerOtpIssuanceEnabled":true}',p||'{"financePostingAllowed":true}',p||'{"executionAllowed":true}',p||'{"cashOutflowAllowed":true}',p||'{"novemberReceiptCreationAllowed":true}',p||'{"delegateSportCenterId":"11"}',p||'{"delegateGlobalId":"101"}',p||'{"permission":"ACCOUNTING_DRAFT_ASSESSMENT_ONLY"}',p||'{"scope":"DEV_ALL"}',p||'{"maxGrantSeconds":3600}',p||'{"requestId":"999999"}',p||jsonb_build_object('candidateDigest',repeat('e',64)),p||jsonb_build_object('parentSnapshotDigest',repeat('f',64)),p||'{"contextDigest":"bad"}',p||'{"revision":"bad"}',p||'{"otpEvidenceId":"1"}',p||'{"proofSignature":"forged"}')) LOOP
  n:=n+1;
  BEGIN INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approver_role,approval_type,metadata) VALUES(1,'sport_center','bayu_projection_delegation_proposal_v10',80,'SC-BAYU-80-20261214','qa-owner@example.invalid','pending','owner','bayu_projection_delegation_proposal_v10',v); RAISE EXCEPTION 'invalid proposal metadata accepted %',n;
  EXCEPTION WHEN insufficient_privilege THEN rejected:=rejected+1; END;
 END LOOP;
 INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approver_role,approval_type,metadata) VALUES(1,'sport_center','bayu_projection_delegation_proposal_v10',80,'SC-BAYU-80-20261214','qa-owner@example.invalid','pending','owner','bayu_projection_delegation_proposal_v10',p) RETURNING id::text INTO proposal_id;
 n:=n+1;
 BEGIN INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approver_role,approval_type,metadata) VALUES(1,'sport_center','bayu_projection_delegation_proposal_v10',80,'SC-BAYU-80-20261214','qa-owner@example.invalid','pending','owner','bayu_projection_delegation_proposal_v10',p); RAISE EXCEPTION 'duplicate proposal accepted'; EXCEPTION WHEN unique_violation THEN rejected:=rejected+1; END;
 -- No assessment or grant, generic approval or financial mutation using role.
 FOR v IN SELECT value FROM jsonb_array_elements('["bayu_projection_finance_assessment_v10","bayu_projection_delegation_grant_v10","release_approval"]') LOOP
  n:=n+1;
  BEGIN INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,doc_number,requested_by,status,approver_role,approval_type,metadata) VALUES(1,'sport_center',v#>>'{}',80,'SC-BAYU-80-20261214','qa-owner@example.invalid','pending','owner',v#>>'{}',p); RAISE EXCEPTION 'higher authority record accepted'; EXCEPTION WHEN insufficient_privilege THEN rejected:=rejected+1; END;
 END LOOP;
 n:=n+1; BEGIN PERFORM qa_private_witness FROM public.approval_requests; RAISE EXCEPTION 'private column access'; EXCEPTION WHEN insufficient_privilege THEN rejected:=rejected+1; END;
 n:=n+1; BEGIN PERFORM last_value FROM public.approval_requests_id_seq; RAISE EXCEPTION 'sequence read permission'; EXCEPTION WHEN insufficient_privilege THEN rejected:=rejected+1; END;
 n:=n+1; BEGIN PERFORM setval('public.approval_requests_id_seq',999999); RAISE EXCEPTION 'sequence update permission'; EXCEPTION WHEN insufficient_privilege THEN rejected:=rejected+1; END;
 n:=n+1; BEGIN UPDATE public.approval_requests SET status='approved' WHERE id::text=proposal_id; RAISE EXCEPTION 'approval update permission'; EXCEPTION WHEN insufficient_privilege THEN rejected:=rejected+1; END;
 n:=n+1; BEGIN DELETE FROM public.approval_requests WHERE id::text=proposal_id; RAISE EXCEPTION 'delete permission'; EXCEPTION WHEN insufficient_privilege THEN rejected:=rejected+1; END;
 n:=n+1; BEGIN INSERT INTO public.bizportal_email_otp_codes(email,purpose,attempts,expires_at) VALUES('qa-owner@example.invalid','v10-QA-not-authorized',0,now()); RAISE EXCEPTION 'OTP insert permission'; EXCEPTION WHEN insufficient_privilege THEN rejected:=rejected+1; END;
 n:=n+1; BEGIN UPDATE public.accounting_entries SET amount=0 WHERE id=33462; RAISE EXCEPTION 'journal update permission'; EXCEPTION WHEN insufficient_privilege THEN rejected:=rejected+1; END;
 n:=n+1; BEGIN INSERT INTO public.fleet_ledger_entries VALUES(2,300000); RAISE EXCEPTION 'Fleet insert permission'; EXCEPTION WHEN insufficient_privilege THEN rejected:=rejected+1; END;
 IF n<>rejected THEN RAISE EXCEPTION 'refusal count %/%',rejected,n; END IF;
 IF (SELECT count(*) FROM public.approval_requests WHERE doc_type IN('bayu_projection_review_request_v10','bayu_projection_delegation_proposal_v10'))<>2 THEN RAISE EXCEPTION 'unexpected v10 cardinality'; END IF;
 RAISE NOTICE 'BAYU_V10_POLICY_NEGATIVE_CONTROLS=%/% PASS',rejected,n;
END $$;
RESET ROLE;
DROP POLICY qa_open_read ON public.approval_requests;
DROP POLICY qa_open_insert ON public.approval_requests;
-- Verify expired v9 grant remains rejected and v9 valid pending request still
-- accepted (rollback the test attempt, never persist an extra v9 row).
SET ROLE sc_bayu_case_review_dev;
DO $$ BEGIN
 BEGIN
  INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,requested_by,status,approver_role,approval_type,metadata,decided_by,decided_at)
    SELECT company_id,module,doc_type,doc_id,requested_by,status,approver_role,approval_type,metadata,decided_by,clock_timestamp() FROM public.approval_requests WHERE id=103;
  RAISE EXCEPTION 'expired v9 grant accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,requested_by,status,approver_role,approval_type,metadata)
    SELECT company_id,module,doc_type,doc_id,requested_by,status,approver_role,approval_type,metadata FROM public.approval_requests WHERE id=100;
  IF NOT FOUND THEN RAISE EXCEPTION 'valid v9 request invisible'; END IF;
  RAISE SQLSTATE 'P7701' USING MESSAGE='intentional fixture rollback';
 EXCEPTION WHEN SQLSTATE 'P7701' THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE bayu_case_otp_qa;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.approval_requests WHERE doc_type LIKE 'bayu_projection_%_v10') THEN RAISE EXCEPTION 'v9 OTP role can read v10'; END IF; END $$;
RESET ROLE;
SET ROLE bayu_existing_release_qa;
DO $$ BEGIN IF (SELECT count(*) FROM public.approval_requests)<>1 OR (SELECT doc_id FROM public.approval_requests)<>939 THEN RAISE EXCEPTION 'existing release visibility changed'; END IF; END $$;
RESET ROLE;
SET ROLE bayu_existing_booking_qa;
DO $$ BEGIN BEGIN PERFORM id FROM public.approval_requests; RAISE EXCEPTION 'booking role approval access'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.approval_requests a WHERE doc_type NOT IN ('bayu_projection_review_request_v10','bayu_projection_delegation_proposal_v10')) IS DISTINCT FROM (SELECT value FROM qa_v10_evidence.baseline WHERE kind='approvals') THEN RAISE EXCEPTION 'legacy approval rows changed'; END IF;
 IF (SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM public.bizportal_email_otp_codes o) IS DISTINCT FROM (SELECT value FROM qa_v10_evidence.baseline WHERE kind='otp') THEN RAISE EXCEPTION 'otp changed'; END IF;
 IF (SELECT amount FROM public.accounting_entries WHERE id=33443)<>300000 OR (SELECT amount FROM public.accounting_entries WHERE id=33462)<>300000 OR (SELECT count(*) FROM public.fleet_ledger_entries)<>1 OR (SELECT amount FROM sport_center.accounting_journals WHERE id=1128)<>300000 THEN RAISE EXCEPTION 'financial witness changed'; END IF;
END $$;
SELECT 'BAYU_V10_PENDING_ONLY_RLS_UNIQUE_LEGACY_ISOLATION=PASS';
