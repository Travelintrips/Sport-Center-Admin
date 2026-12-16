#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
c="sc-bayu-delegation-policy-ci-$$"
trap 'docker rm -f "$c" >/dev/null 2>&1 || true' EXIT
docker run --rm -d --name "$c" -e POSTGRES_PASSWORD=bayu_policy_disposable -e POSTGRES_DB=bayu_delegation_policy_ci postgres:17-alpine >/dev/null
ready=false
for i in $(seq 1 40); do
 if docker logs "$c" 2>&1 | grep -q "PostgreSQL init process complete; ready for start up." && docker exec "$c" psql -U postgres -d bayu_delegation_policy_ci -Atqc "SELECT 1" 2>/dev/null | grep -qx 1; then ready=true; break; fi
 sleep 1
done
if [ "$ready" != true ]; then echo BAYU_POLICY_QA_PG_NOT_READY >&2; exit 1; fi
docker exec -i "$c" psql -U postgres -d bayu_delegation_policy_ci -v ON_ERROR_STOP=1 < bayu-delegation-policy.qa.sql
