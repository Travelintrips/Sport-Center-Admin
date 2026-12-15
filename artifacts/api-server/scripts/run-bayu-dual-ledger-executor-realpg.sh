#!/usr/bin/env bash
set -euo pipefail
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

# Captured PROD report definitions and candidate pair treatment: QA only.
docker exec "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE bayu_reporting_ci" >/dev/null
docker exec -i "$container" psql -U postgres -d bayu_reporting_ci -v ON_ERROR_STOP=1 < "$(dirname "$0")/bayu-report-views-pg17-qa.sql"
