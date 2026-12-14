#!/usr/bin/env bash
set -euo pipefail
# Disposable isolated postgres 17. Never accepts database URL or existing container.
container="sc-bayu-atomic-ci-$$"
cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run --rm -d --name "$container" -e POSTGRES_PASSWORD=disposable_ci_only postgres:17-alpine >/dev/null
for i in $(seq 1 25); do
 if docker exec "$container" pg_isready -U postgres >/dev/null 2>&1; then break; fi
 sleep 1
done
log=$(mktemp)
trap 'rm -f "$log"; cleanup' EXIT
docker exec -i "$container" psql -v ON_ERROR_STOP=1 -U postgres -d postgres < "$(dirname "$0")/bayu-atomic-pg17-e2e.sql" > "$log" 2>&1
for marker in PASS_BANK_FAILURE_CAUSES_SUBTRANSACTION_ROLLBACK PASS_NO_PARTIAL_CORRECTION PASS_ATOMIC_CORRECTION_FINANCIAL_ZERO_SUM PASS_REPLAY_REJECTED PASS_BANK_RECEIPT_UNIQUE; do
 grep -q "$marker" "$log" || { tail -30 "$log"; echo "MISSING:$marker"; exit 1; }
done
echo "BAYU_PG17_ATOMIC_E2E=PASS (5 controls)"
