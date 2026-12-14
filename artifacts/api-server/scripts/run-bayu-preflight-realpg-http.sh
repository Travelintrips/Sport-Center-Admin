#!/usr/bin/env bash
set -euo pipefail
container="sc-bayu-preflight-ci-$$"
cleanup(){ docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run --rm -d --name "$container" -e POSTGRES_PASSWORD=bayu_only_disposable -p 127.0.0.1:55486:5432 postgres:17-alpine >/dev/null
ready=false
for i in $(seq 1 40); do
 if docker logs "$container" 2>&1 | grep -q "PostgreSQL init process complete; ready for start up." &&
    docker exec "$container" psql -U postgres -d postgres -Atqc "SELECT 1" 2>/dev/null | grep -qx 1; then ready=true; break; fi
 sleep 1
done
if [ "$ready" != true ]; then echo BAYU_PREFLIGHT_POSTGRES_NOT_READY >&2; docker logs "$container" 2>&1 | tail -20 >&2; exit 1; fi
docker exec "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE bayu_preflight_ci" >/dev/null
export NODE_ENV=test NODE_OPTIONS=--experimental-vm-modules
export BAYU_PREFLIGHT_REALPG_TEST_URL="postgresql://postgres:bayu_only_disposable@127.0.0.1:55486/bayu_preflight_ci"
npx --yes pnpm@10.33.0 --filter @workspace/api-server exec jest --runInBand --runTestsByPath src/routes/__tests__/bayuHistoricalPreflight.realPg.test.ts
echo "BAYU_REAL_HTTP_POSTGRESQL17_PREFLIGHT=PASS"
