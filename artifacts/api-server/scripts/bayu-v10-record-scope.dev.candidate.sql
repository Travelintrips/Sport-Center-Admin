-- Candidate only. CST-DEV targeted project xssrfshdrtdfupgqwfdw; never auto-
-- migrated. Review the exact baseline first. This script is tested ONLY in
-- disposable PG17: no role grants, OTP, assessment, posting, or data updates.
DO $bayu_v10_record_scope$
DECLARE
 role_rec record; old_read text; old_insert text; checked integer; name text; select_cols text[]; insert_cols text[]; id_sequence text;
 new_read constant text := $read$company_id=1 AND module='sport_center' AND doc_id=80 AND doc_type IN ('bayu_projection_review_request_v10','bayu_projection_delegation_proposal_v10')$read$;
 new_insert constant text := $insert$
  company_id=1 AND module='sport_center' AND doc_id=80 AND doc_number='SC-BAYU-80-20261214'
  AND status='pending' AND approved_by IS NULL AND approved_at IS NULL AND decided_by IS NULL AND decided_at IS NULL
  AND lower(btrim(requested_by))=(SELECT lower(btrim(email)) FROM bayu_case_private_dev.principals WHERE kind='owner')
  AND metadata->>'candidateDigest' ~ '^[a-f0-9]{64}$' AND metadata->>'parentSnapshotDigest' ~ '^[a-f0-9]{64}$'
  AND metadata->>'candidateDigest'<>metadata->>'parentSnapshotDigest'
  AND (
   (doc_type='bayu_projection_review_request_v10' AND approval_type=doc_type AND approver_role='finance_approver'
    AND metadata=jsonb_build_object(
     'purpose','sc-bayu-80-projection-review-request-v10','requestOnly',true,'version','v10-candidate',
     'candidateDigest',metadata->>'candidateDigest','parentSnapshotDigest',metadata->>'parentSnapshotDigest',
     'caseId','SC-BAYU-80-20261214','companyId',1,'membershipId',80,'duplicateMembershipPaymentId',51,
     'octoberMembershipPaymentId',75,'preserveMembershipPaymentIds',jsonb_build_array(36,46,138),
     'duplicatePublicEntryId',33462,'preservePublicEntryId',33443,'draftPostingDate','2026-09-08',
     'requiredDecisions',jsonb_build_array('DUPLICATE_NO_BANK_OUTFLOW','TAX_TREATMENT_AND_HISTORICAL_POSTING_PERIOD','AUTHORIZED_MIRROR_REVIEW_FINALIZATION','REPORT_PAIR_RECONCILIATION','DISTINCT_HISTORICAL_FLEET_PROJECTION_REVERSAL'),
     'executionAllowed',false,'financePostingAllowed',false,'ownerOtpVerified',false,'ownerOtpIssuanceEnabled',false,'cashOutflowAllowed',false,'novemberReceiptCreationAllowed',false))
   OR
   (doc_type='bayu_projection_delegation_proposal_v10' AND approval_type=doc_type AND approver_role='owner'
    AND metadata->>'requestId' ~ '^[1-9][0-9]{0,18}$' AND metadata->>'revision' ~ '^[a-f0-9]{40}$' AND metadata->>'contextDigest' ~ '^[a-f0-9]{64}$'
    AND lower(btrim(requested_by))<>(SELECT lower(btrim(email)) FROM bayu_case_private_dev.principals WHERE kind='reviewer')
    AND metadata->>'delegateSportCenterId'=(SELECT sc_id FROM bayu_case_private_dev.principals WHERE kind='reviewer')
    AND metadata->>'delegateGlobalId'=(SELECT global_id FROM bayu_case_private_dev.principals WHERE kind='reviewer')
    AND metadata=jsonb_build_object(
     'purpose','sc-bayu-80-projection-delegation-proposal-v10','proposalOnly',true,'version','v10-candidate',
     'caseId','SC-BAYU-80-20261214','companyId',1,'membershipId',80,'requestId',metadata->>'requestId',
     'candidateDigest',metadata->>'candidateDigest','parentSnapshotDigest',metadata->>'parentSnapshotDigest',
     'revision',metadata->>'revision','delegateSportCenterId',metadata->>'delegateSportCenterId','delegateGlobalId',metadata->>'delegateGlobalId',
     'scope','DEV_CASE_80_ONLY','permission','PROJECTION_DRAFT_ASSESSMENT_ONLY','maxGrantSeconds',1800,
     'contextDigest',metadata->>'contextDigest','grantActive',false,'otpIssuanceAllowed',false,
     'executionAllowed',false,'financePostingAllowed',false,'ownerOtpVerified',false,'ownerOtpIssuanceEnabled',false,'cashOutflowAllowed',false,'novemberReceiptCreationAllowed',false)
    AND EXISTS(SELECT 1 FROM public.approval_requests r WHERE r.company_id=1 AND r.module='sport_center' AND r.doc_id=80
     AND r.doc_number='SC-BAYU-80-20261214' AND r.doc_type='bayu_projection_review_request_v10' AND r.approval_type=r.doc_type
     AND r.approver_role='finance_approver' AND r.status='pending' AND r.approved_by IS NULL AND r.approved_at IS NULL AND r.decided_by IS NULL AND r.decided_at IS NULL
     AND lower(btrim(r.requested_by))=lower(btrim(approval_requests.requested_by)) AND r.id::text=approval_requests.metadata->>'requestId'
     AND r.metadata->>'version'='v10-candidate' AND r.metadata->>'purpose'='sc-bayu-80-projection-review-request-v10'
     AND r.metadata->'requestOnly'='true'::jsonb AND r.metadata->'executionAllowed'='false'::jsonb AND r.metadata->'financePostingAllowed'='false'::jsonb
     AND r.metadata->'ownerOtpVerified'='false'::jsonb AND r.metadata->'ownerOtpIssuanceEnabled'='false'::jsonb
     AND r.metadata->>'candidateDigest'=approval_requests.metadata->>'candidateDigest' AND r.metadata->>'parentSnapshotDigest'=approval_requests.metadata->>'parentSnapshotDigest'
     AND r.metadata=jsonb_build_object('purpose','sc-bayu-80-projection-review-request-v10','requestOnly',true,'version','v10-candidate',
       'candidateDigest',approval_requests.metadata->>'candidateDigest','parentSnapshotDigest',approval_requests.metadata->>'parentSnapshotDigest',
       'caseId','SC-BAYU-80-20261214','companyId',1,'membershipId',80,'duplicateMembershipPaymentId',51,
       'octoberMembershipPaymentId',75,'preserveMembershipPaymentIds',jsonb_build_array(36,46,138),'duplicatePublicEntryId',33462,
       'preservePublicEntryId',33443,'draftPostingDate','2026-09-08',
       'requiredDecisions',jsonb_build_array('DUPLICATE_NO_BANK_OUTFLOW','TAX_TREATMENT_AND_HISTORICAL_POSTING_PERIOD','AUTHORIZED_MIRROR_REVIEW_FINALIZATION','REPORT_PAIR_RECONCILIATION','DISTINCT_HISTORICAL_FLEET_PROJECTION_REVERSAL'),
       'executionAllowed',false,'financePostingAllowed',false,'ownerOtpVerified',false,'ownerOtpIssuanceEnabled',false,'cashOutflowAllowed',false,'novemberReceiptCreationAllowed',false)))
  )
 $insert$;
BEGIN
 PERFORM set_config('lock_timeout','3s',true);
 IF to_regclass('sport_center.qris_email_transactions_dev') IS NULL OR to_regclass('sport_center.qris_email_transactions') IS NOT NULL THEN RAISE EXCEPTION 'BAYU_V10_DEV_SANDBOX_ONLY'; END IF;
 SELECT * INTO role_rec FROM pg_roles WHERE rolname='sc_bayu_case_review_dev';
 IF NOT FOUND OR role_rec.rolcanlogin OR role_rec.rolsuper OR role_rec.rolbypassrls OR role_rec.rolinherit OR role_rec.rolcreatedb OR role_rec.rolcreaterole OR role_rec.rolconnlimit<>0 THEN RAISE EXCEPTION 'BAYU_V10_DISABLED_REVIEW_ROLE_REQUIRED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sc_bayu_review_login_dev' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND rolconnlimit=0) THEN RAISE EXCEPTION 'BAYU_V10_DISABLED_LOGIN_REQUIRED'; END IF;
 IF (SELECT count(*) FROM bayu_case_private_dev.principals WHERE kind IN('owner','reviewer') AND length(btrim(email))>0 AND length(btrim(sc_id))>0 AND length(btrim(global_id))>0)<>2 OR
 NOT EXISTS(SELECT 1 FROM bayu_case_private_dev.principals o CROSS JOIN bayu_case_private_dev.principals f WHERE o.kind='owner' AND f.kind='reviewer' AND lower(btrim(o.email))<>lower(btrim(f.email)) AND o.sc_id<>f.sc_id AND o.global_id<>f.global_id) THEN RAISE EXCEPTION 'BAYU_V10_DISTINCT_FIXED_PRINCIPALS_REQUIRED'; END IF;
 SELECT array_agg(a.attname::text ORDER BY a.attname::text) FILTER(WHERE has_column_privilege(role_rec.oid,a.attrelid,a.attnum,'SELECT')),
        array_agg(a.attname::text ORDER BY a.attname::text) FILTER(WHERE has_column_privilege(role_rec.oid,a.attrelid,a.attnum,'INSERT'))
 INTO select_cols,insert_cols FROM pg_attribute a WHERE a.attrelid=to_regclass('public.approval_requests') AND a.attnum>0 AND NOT a.attisdropped;
 id_sequence:=pg_get_serial_sequence('public.approval_requests','id');
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('public.approval_requests') AND relrowsecurity AND relowner<>role_rec.oid) OR
  has_table_privilege(role_rec.oid,'public.approval_requests','SELECT') OR has_table_privilege(role_rec.oid,'public.approval_requests','INSERT') OR
  select_cols IS DISTINCT FROM ARRAY['approval_type','approved_at','approved_by','approver_role','company_id','decided_at','decided_by','doc_id','doc_number','doc_type','id','metadata','module','requested_by','status']::text[] OR
  insert_cols IS DISTINCT FROM ARRAY['approval_type','approved_at','approved_by','approver_role','company_id','decided_at','decided_by','doc_id','doc_number','doc_type','metadata','module','requested_by','status']::text[] OR
  id_sequence IS NULL OR NOT has_sequence_privilege(role_rec.oid,id_sequence,'USAGE') OR has_sequence_privilege(role_rec.oid,id_sequence,'SELECT') OR has_sequence_privilege(role_rec.oid,id_sequence,'UPDATE') OR
  has_any_column_privilege(role_rec.oid,'public.approval_requests','UPDATE') OR has_table_privilege(role_rec.oid,'public.approval_requests','DELETE') OR has_table_privilege(role_rec.oid,'public.approval_requests','TRUNCATE') THEN RAISE EXCEPTION 'BAYU_V10_APPROVAL_PRIVILEGE_BASELINE_REQUIRED'; END IF;
 FOREACH name IN ARRAY ARRAY['public.bizportal_email_otp_codes','public.accounting_entries','public.accounting_entry_lines','public.fleet_ledger_entries','sport_center.accounting_journals','sport_center.accounting_journal_lines'] LOOP
  IF to_regclass(name) IS NULL OR has_any_column_privilege(role_rec.oid,name,'INSERT') OR has_any_column_privilege(role_rec.oid,name,'UPDATE') OR has_table_privilege(role_rec.oid,name,'DELETE') OR has_table_privilege(role_rec.oid,name,'TRUNCATE') THEN RAISE EXCEPTION 'BAYU_V10_FINANCIAL_OR_OTP_WRITE_BASELINE'; END IF;
 END LOOP;
 SELECT count(*) INTO checked FROM pg_policies WHERE schemaname='public' AND tablename='approval_requests' AND 'sc_bayu_case_review_dev'=ANY(roles);
 IF checked<>4 THEN RAISE EXCEPTION 'BAYU_V10_APPROVAL_POLICY_BASELINE_CHANGED'; END IF;
 SELECT count(*) INTO checked FROM pg_policies WHERE schemaname='public' AND tablename='approval_requests' AND roles=ARRAY['sc_bayu_case_review_dev']::name[]
 AND ((cmd='SELECT' AND md5(qual)='7e3744bf2606716be38fd777987ddeea' AND with_check IS NULL AND ((policyname='bayu_review_case_read_dev' AND permissive='PERMISSIVE') OR (policyname='bayu_review_case_read_limit_dev' AND permissive='RESTRICTIVE')))
 OR (cmd='INSERT' AND qual IS NULL AND md5(with_check)='df4e165716e462d153370410beabfa67' AND ((policyname='bayu_review_case_insert_dev' AND permissive='PERMISSIVE') OR (policyname='bayu_review_case_insert_limit_dev' AND permissive='RESTRICTIVE'))));
 IF checked<>4 THEN RAISE EXCEPTION 'BAYU_V10_APPROVAL_POLICY_BASELINE_CHANGED'; END IF;
 IF EXISTS(SELECT 1 FROM public.approval_requests WHERE company_id=1 AND module='sport_center' AND doc_id=80 AND doc_type IN ('bayu_projection_review_request_v10','bayu_projection_delegation_proposal_v10','bayu_projection_finance_assessment_v10','bayu_projection_delegation_grant_v10')) OR to_regclass('public.bayu_v10_pending_record_unique_dev') IS NOT NULL THEN RAISE EXCEPTION 'BAYU_V10_EXISTING_RECORD_OR_INDEX_REVIEW_REQUIRED'; END IF;
 -- Preserve the exact old branches, add an identically constrained branch to
 -- BOTH the permissive and restrictive policies. No new role or table grant.
 SELECT qual INTO STRICT old_read FROM pg_policies WHERE schemaname='public' AND tablename='approval_requests' AND policyname='bayu_review_case_read_dev';
 SELECT with_check INTO STRICT old_insert FROM pg_policies WHERE schemaname='public' AND tablename='approval_requests' AND policyname='bayu_review_case_insert_dev';
 FOREACH name IN ARRAY ARRAY['bayu_review_case_read_dev','bayu_review_case_read_limit_dev'] LOOP
  EXECUTE format('ALTER POLICY %I ON public.approval_requests USING ((%s) OR (%s))',name,old_read,new_read);
 END LOOP;
 FOREACH name IN ARRAY ARRAY['bayu_review_case_insert_dev','bayu_review_case_insert_limit_dev'] LOOP
  EXECUTE format('ALTER POLICY %I ON public.approval_requests WITH CHECK ((%s) OR (%s))',name,old_insert,new_insert);
 END LOOP;
 -- One immutable request and one inert proposal per target case. This is
 -- stronger than a race-prone NOT EXISTS check and leaves v9 and other cases alone.
 CREATE UNIQUE INDEX bayu_v10_pending_record_unique_dev ON public.approval_requests(company_id,module,doc_id,doc_type)
 WHERE company_id=1 AND module='sport_center' AND doc_id=80 AND doc_type IN ('bayu_projection_review_request_v10','bayu_projection_delegation_proposal_v10');
 SELECT count(*) INTO checked FROM pg_policies WHERE schemaname='public' AND tablename='approval_requests' AND roles=ARRAY['sc_bayu_case_review_dev']::name[] AND ((cmd='SELECT' AND qual LIKE '%bayu_projection_delegation_proposal_v10%') OR (cmd='INSERT' AND with_check LIKE '%bayu_projection_delegation_proposal_v10%'));
 IF checked<>4 THEN RAISE EXCEPTION 'BAYU_V10_APPROVAL_POLICY_POSTCHECK_FAILED'; END IF;
END
$bayu_v10_record_scope$;
