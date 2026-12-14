#!/usr/bin/env bash
set -euo pipefail
# Deliberately nonempty fixture in a wholly disposable localhost PostgreSQL.
# A failed beforeAll must never cause test afterAll to remove non-owned objects.
container="sc-bayu-refusal-ci-$$"
qa_password="qa17"
cleanup(){ docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run --rm -d --name "$container" -e POSTGRES_PASSWORD="$qa_password" -p 127.0.0.1:55486:5432 postgres:17-alpine >/dev/null
ready=false
for i in $(seq 1 40); do
 if docker logs "$container" 2>&1 | grep -q "PostgreSQL init process complete; ready for start up." &&
    docker exec "$container" psql -U postgres -d postgres -Atqc "SELECT 1" 2>/dev/null | grep -qx 1; then ready=true; break; fi
 sleep 1
done
if [ "$ready" != true ]; then echo BAYU_REFUSAL_PG_NOT_READY >&2; exit 1; fi
docker exec "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE bayu_preflight_ci" >/dev/null
docker exec "$container" psql -U postgres -d bayu_preflight_ci -v ON_ERROR_STOP=1 -c "
 CREATE SCHEMA sport_center;
 CREATE TABLE sport_center.operator_sentinel(id integer PRIMARY KEY);
 INSERT INTO sport_center.operator_sentinel VALUES(1);" >/dev/null
export NODE_ENV=test NODE_OPTIONS=--experimental-vm-modules
export BAYU_PREFLIGHT_REALPG_TEST_URL="$(printf 'postgresql://postgres:%s@127.0.0.1:55486/bayu_preflight_ci' "$qa_password")"
out=$(mktemp)
trap 'rm -f "$out"; cleanup' EXIT
if npx --yes pnpm@10.33.0 --filter @workspace/api-server exec jest --runInBand --runTestsByPath src/routes/__tests__/bayuHistoricalPreflight.realPg.test.ts >"$out" 2>&1; then
 echo "REFUSAL_FIXTURE_TEST_UNEXPECTEDLY_PASSED" >&2; exit 1
fi
if ! grep -q "BAYU_REALPG_FIXTURE_NOT_EMPTY" "$out"; then
 echo "REFUSAL_FIXTURE_TEST_WRONG_REASON" >&2
 tail -16 "$out" >&2
 exit 1
fi
count=$(docker exec "$container" psql -U postgres -d bayu_preflight_ci -Atqc "SELECT COUNT(*) FROM sport_center.operator_sentinel WHERE id=1")
if [ "$count" != 1 ]; then echo "PREEXISTING_FIXTURE_NOT_PRESERVED" >&2; exit 1; fi
echo "BAYU_REFUSAL_PRESERVES_PREEXISTING_DB=PASS"
