#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
c="sc-bayu-v10-record-policy-ci-$$"
trap 'docker rm -f "$c" >/dev/null 2>&1 || true' EXIT
docker run --rm -d --name "$c" -e POSTGRES_PASSWORD=bayu_policy_disposable -e POSTGRES_DB=bayu_delegation_policy_ci postgres:17-alpine >/dev/null
ready=false
for i in $(seq 1 40); do
 if docker logs "$c" 2>&1 | grep -q 'PostgreSQL init process complete; ready for start up.' && docker exec "$c" psql -U postgres -d bayu_delegation_policy_ci -Atqc 'SELECT 1' 2>/dev/null | grep -qx 1; then ready=true; break; fi
 sleep 1
done
if [ "$ready" != true ]; then echo BAYU_POLICY_QA_PG_NOT_READY >&2; exit 1; fi
for f in bayu-delegation-policy.qa.sql bayu-v10-record-policy-baseline.qa.sql; do
 docker exec -i "$c" psql -U postgres -d bayu_delegation_policy_ci -v ON_ERROR_STOP=1 < "$f"
done
# Each drift is injected inside a disposable transaction. psql exits on
# the expected guard; disconnect rolls back the injected fixture change.
log=$(mktemp)
trap 'rm -f "$log"; docker rm -f "$c" >/dev/null 2>&1 || true' EXIT
expect_refusal(){
 local prefix="$1" expected="$2"
 if { printf 'BEGIN;\n%s\n' "$prefix"; cat bayu-v10-record-scope.dev.candidate.sql; printf '\nROLLBACK;\n'; } | docker exec -i "$c" psql -U postgres -d bayu_delegation_policy_ci -v ON_ERROR_STOP=1 > "$log" 2>&1; then
  echo "BAYU_V10_GUARD_UNEXPECTED_SUCCESS: $expected" >&2; exit 1
 fi
 if ! grep -q "$expected" "$log"; then cat "$log" >&2; exit 1; fi
 echo "$expected=PASS"
}
expect_refusal "CREATE TABLE sport_center.qris_email_transactions(id int);" BAYU_V10_DEV_SANDBOX_ONLY
expect_refusal "ALTER ROLE sc_bayu_review_login_dev LOGIN;" BAYU_V10_DISABLED_LOGIN_REQUIRED
expect_refusal "UPDATE bayu_case_private_dev.principals SET global_id='101' WHERE kind='reviewer';" BAYU_V10_DISTINCT_FIXED_PRINCIPALS_REQUIRED
expect_refusal "GRANT SELECT ON public.approval_requests TO sc_bayu_case_review_dev;" BAYU_V10_APPROVAL_PRIVILEGE_BASELINE_REQUIRED
expect_refusal "ALTER POLICY bayu_review_case_read_limit_dev ON public.approval_requests USING (true);" BAYU_V10_APPROVAL_POLICY_BASELINE_CHANGED
expect_refusal "INSERT INTO public.approval_requests(company_id,module,doc_type,doc_id,requested_by,status,metadata) VALUES(1,'sport_center','bayu_projection_review_request_v10',80,'qa-owner@example.invalid','pending','{}');" BAYU_V10_EXISTING_RECORD_OR_INDEX_REVIEW_REQUIRED
for f in bayu-v10-record-scope.dev.candidate.sql bayu-v10-record-policy-verify.qa.sql; do
 docker exec -i "$c" psql -U postgres -d bayu_delegation_policy_ci -v ON_ERROR_STOP=1 < "$f"
done
expect_refusal "SELECT 1;" BAYU_V10_APPROVAL_POLICY_BASELINE_CHANGED
echo BAYU_V10_POLICY_REAPPLY_REFUSED=PASS
