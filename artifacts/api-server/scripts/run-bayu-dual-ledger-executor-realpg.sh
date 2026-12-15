#!/usr/bin/env bash
set -euo pipefail
# Candidate Finance envelope has no runtime auth or writes; regress independently.
node --test "$(dirname "$0")/bayu-projection-finance-review.candidate.test.mjs" "$(dirname "$0")/bayu-review-snapshot.test.mjs"
container="sc-bayu-executor-pg17-$$"
cleanup(){ docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run --rm -d --name "$container" -e POSTGRES_PASSWORD=qa17 -p 127.0.0.1:55487:5432 postgres:17-alpine >/dev/null
ready=false
for i in $(seq 1 40); do
 if docker logs "$container" 2>&1 | grep -q "PostgreSQL init process complete; ready for start up." &&
    docker exec "$container" psql -U postgres -d postgres -Atqc "SELECT 1" 2>/dev/null | grep -qx 1; then ready=true; break; fi
 sleep 1
done
if [ "$ready" != true ]; then echo "BAYU_EXECUTOR_PG17_NOT_READY" >&2; exit 1; fi
docker exec "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE bayu_exec_ci" >/dev/null
# Seed the original financial records ONLY; do not run the earlier test script's simulated correction.
sed '/^-- Run a \*rejected\* correction/,$d' "$(dirname "$0")/bayu-dual-ledger-pg17-contract.sql" |
  docker exec -i "$container" psql -U postgres -d bayu_exec_ci -v ON_ERROR_STOP=1 >/dev/null
docker exec "$container" psql -U postgres -d bayu_exec_ci -v ON_ERROR_STOP=1 -c "
 CREATE TABLE bayu_dual_qa.bank_claim(ref text PRIMARY KEY,amount numeric NOT NULL,
   allocated_payment_id integer UNIQUE REFERENCES bayu_dual_qa.member_periods(id));
 INSERT INTO bayu_dual_qa.bank_claim VALUES('611021030026',300000,NULL);
 CREATE TABLE bayu_dual_qa.release_evidence(id integer PRIMARY KEY,scope text NOT NULL,
   merchant_issuer_ref text NOT NULL,merchant_acquirer_ref text NOT NULL,
   status text NOT NULL,consumed_at timestamptz);
" >/dev/null
export NODE_ENV=test
export BAYU_EXECUTOR_QA_PG_URL="postgresql://postgres:qa17@127.0.0.1:55487/bayu_exec_ci"
(cd artifacts/api-server && node --test scripts/bayu-dual-ledger-executor.realpg.mjs)
echo BAYU_EXECUTOR_ACTUAL_POSTGRESQL17_QA=PASS

# Next-stage schema subset: real object names and existing catalog-derived
# guard definitions, still a fresh isolated DB with synthetic parent records.
docker exec "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE bayu_schema_ci" >/dev/null
node artifacts/api-server/scripts/bayu-ledger-schema-fixture.mjs |
 docker exec -i "$container" psql -U postgres -d bayu_schema_ci -v ON_ERROR_STOP=1 >/dev/null
export BAYU_SCHEMA_QA_PG_URL="postgresql://postgres:qa17@127.0.0.1:55487/bayu_schema_ci"
(cd artifacts/api-server && node --test scripts/bayu-ledger-schema-stage.realpg.mjs)
echo BAYU_LEDGER_SCHEMA_STAGE_QA=PASS

# Separate disposable database WITH the unchanged captured production mirror
# guard. A successful QA result here is refusal + complete rollback, NOT a
# successful financial correction.
docker exec "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE bayu_schema_mirror_ci" >/dev/null
node artifacts/api-server/scripts/bayu-ledger-schema-fixture.mjs |
 docker exec -i "$container" psql -U postgres -d bayu_schema_mirror_ci -v ON_ERROR_STOP=1 >/dev/null
export BAYU_SCHEMA_QA_PG_URL="postgresql://postgres:qa17@127.0.0.1:55487/bayu_schema_mirror_ci"
(cd artifacts/api-server && node --test scripts/bayu-ledger-schema-stage.realpg.mjs)
echo BAYU_ACTUAL_MIRROR_GUARD_REFUSAL_QA=PASS


# Captured PROD report definitions and candidate pair treatment: QA only.
docker exec "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE bayu_reporting_ci" >/dev/null
docker exec -i "$container" psql -U postgres -d bayu_reporting_ci -v ON_ERROR_STOP=1 < "$(dirname "$0")/bayu-report-views-pg17-qa.sql"

# Execute the reviewable candidate DDL against captured PROD views in an isolated DB.
# This is not installed by application migrations or deployed to any live database.
docker exec "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE bayu_report_patch_ci" >/dev/null
{
  sed -e 's/bayu_reporting_ci/bayu_report_patch_ci/g' -e '/^-- In a real reviewed lifecycle/,$d' "$(dirname "$0")/bayu-report-views-pg17-qa.sql"
  cat "$(dirname "$0")/bayu-scoped-report-patch-setup.qa.sql"
  cat "$(dirname "$0")/bayu-scoped-report-patch.candidate.sql"
  cat "$(dirname "$0")/bayu-scoped-report-patch-verify.qa.sql"
} | docker exec -i "$container" psql -U postgres -d bayu_report_patch_ci -v ON_ERROR_STOP=1
out=$(mktemp)
if docker exec -i "$container" psql -U postgres -d bayu_report_patch_ci -v ON_ERROR_STOP=1 < "$(dirname "$0")/bayu-scoped-report-patch.candidate.sql" >"$out" 2>&1; then
  echo BAYU_SCOPED_REPORT_PATCH_REAPPLY_UNEXPECTED >&2; rm -f "$out"; exit 1
fi
if ! grep -q 'BAYU_SCOPED_REPORT_ACTUAL_PROD_BASELINE_MISMATCH' "$out"; then cat "$out" >&2; rm -f "$out"; exit 1; fi
rm -f "$out"
echo BAYU_SCOPED_REPORT_CHANGED_BASELINE_REFUSED=PASS
# Test rollback refusal with a synthetic linked offset, then restore the original
# definitions only before a financial event in the disposable fixture.
docker exec "$container" psql -U postgres -d bayu_report_patch_ci -v ON_ERROR_STOP=1 -c "INSERT INTO public.accounting_entries(id,company_id,date,status,journal_id,source,source_id,previous_entry_id) VALUES(99004,1,'2026-09-08','posted',8194,'historical_duplicate_reversal',33462,33462)" >/dev/null
out=$(mktemp)
if docker exec -i "$container" psql -U postgres -d bayu_report_patch_ci -v ON_ERROR_STOP=1 < "$(dirname "$0")/bayu-scoped-report-restore.candidate.sql" >"$out" 2>&1; then
  echo BAYU_SCOPED_REPORT_RESTORE_UNEXPECTED >&2; rm -f "$out"; exit 1
fi
if ! grep -q 'BAYU_REPORT_RESTORE_REFUSED_FINANCIAL_PAIR_EXISTS_OR_SOURCE_DRIFT' "$out"; then cat "$out" >&2; rm -f "$out"; exit 1; fi
rm -f "$out"
docker exec "$container" psql -U postgres -d bayu_report_patch_ci -v ON_ERROR_STOP=1 -c "DELETE FROM public.accounting_entries WHERE id=99004" >/dev/null
# A projected reversal is also financial evidence, even if the public pair
# is missing. Never restore the view while its scoped downstream offset exists.
docker exec "$container" psql -U postgres -d bayu_report_patch_ci -v ON_ERROR_STOP=1 -c "INSERT INTO public.fleet_ledger_entries(company_id,source_type,source_id) VALUES(1,'historical_duplicate_reversal',33462)" >/dev/null
out=$(mktemp)
if docker exec -i "$container" psql -U postgres -d bayu_report_patch_ci -v ON_ERROR_STOP=1 < "$(dirname "$0")/bayu-scoped-report-restore.candidate.sql" >"$out" 2>&1; then
  echo BAYU_REPORT_RESTORE_MIRROR_OFFSET_UNEXPECTED >&2; rm -f "$out"; exit 1
fi
if ! grep -q 'BAYU_REPORT_RESTORE_REFUSED_FINANCIAL_PAIR_EXISTS_OR_SOURCE_DRIFT' "$out"; then cat "$out" >&2; rm -f "$out"; exit 1; fi
rm -f "$out"
docker exec "$container" psql -U postgres -d bayu_report_patch_ci -v ON_ERROR_STOP=1 -c "DELETE FROM public.fleet_ledger_entries WHERE company_id=1 AND source_type='historical_duplicate_reversal' AND source_id=33462" >/dev/null
echo BAYU_REPORT_RESTORE_PROJECTED_OFFSET_REFUSED=PASS
docker exec -i "$container" psql -U postgres -d bayu_report_patch_ci -v ON_ERROR_STOP=1 < "$(dirname "$0")/bayu-scoped-report-restore.candidate.sql"
restored=$(docker exec "$container" psql -U postgres -d bayu_report_patch_ci -Atqc "SELECT count(*) FROM pg_views WHERE schemaname='public' AND ((viewname='accounting_balance_sheet_v' AND md5(definition)='53e541e065647ed575ddcc9402f49c3a') OR (viewname='accounting_profit_loss_v' AND md5(definition)='7cf80a6bf4b1480352112b287eb7de0b') OR (viewname='accounting_trial_balance_v' AND md5(definition)='8959fe60c3ece70b90ab99b886ae7a83'))")
test "$restored" = 3
echo BAYU_SCOPED_REPORT_PRE_POSTING_RESTORE_QA=PASS
