#!/usr/bin/env bash
set -euo pipefail
# Disposable isolated postgres 17. Never accepts database URL or existing container.
container="sc-bayu-atomic-ci-$$"
cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run --rm -d --name "$container" -e POSTGRES_PASSWORD=disposable_ci_only postgres:17-alpine >/dev/null
# pg_isready can report the temporary bootstrap server before the final
# postgres entrypoint restart. Wait for final init completion and SQL readback.
ready=false
for i in $(seq 1 40); do
 if docker logs "$container" 2>&1 | grep -q "PostgreSQL init process complete; ready for start up." &&
    docker exec "$container" psql -U postgres -d postgres -Atqc "SELECT 1" 2>/dev/null | grep -qx 1; then
   ready=true
   break
 fi
 sleep 1
done
if [ "$ready" != true ]; then
 echo "BAYU_PG17_NOT_READY" >&2
 docker logs "$container" 2>&1 | tail -25 >&2
 exit 1
fi
log=$(mktemp)
trap 'rm -f "$log"; cleanup' EXIT
if ! docker exec -i "$container" psql -v ON_ERROR_STOP=1 -U postgres -d postgres < "$(dirname "$0")/bayu-atomic-pg17-e2e.sql" > "$log" 2>&1; then
 echo "BAYU_PG17_SQL_FAILED" >&2
 tail -35 "$log" >&2
 docker logs "$container" 2>&1 | tail -12 >&2
 exit 1
fi
for marker in PASS_BANK_FAILURE_CAUSES_SUBTRANSACTION_ROLLBACK PASS_NO_PARTIAL_CORRECTION PASS_ATOMIC_CORRECTION_FINANCIAL_ZERO_SUM PASS_REPLAY_REJECTED PASS_BANK_RECEIPT_UNIQUE; do
 grep -q "$marker" "$log" || { tail -30 "$log"; echo "MISSING:$marker"; exit 1; }
done
# Validate the distinct Sport Center and public/BizPortal posted-ledger
# compensating lines with their different tax rounding (isolated schema only).
dual_log=$(mktemp)
if ! docker exec -i "$container" psql -v ON_ERROR_STOP=1 -U postgres -d postgres < "$(dirname "$0")/bayu-dual-ledger-pg17-contract.sql" > "$dual_log" 2>&1; then
  echo "BAYU_DUAL_LEDGER_PG17_FAILED" >&2; tail -30 "$dual_log" >&2; rm -f "$dual_log"; exit 1
fi
for marker in PASS_BOTH_LEDGERS_ROLLBACK_ON_MISSING_BANK_EVIDENCE PASS_BOTH_SOURCE_JOURNALS_UNCHANGED_ON_REJECT PASS_DUAL_LEDGER_REVERSAL_BALANCED_INDEPENDENT_VAT_ROUNDING PASS_VALID_46_PRESERVED_DUPLICATE_51_COMPENSATED PASS_DUAL_LEDGER_REPLAY_REJECTED PASS_EXACT_ACCOUNT_LINES_AND_VALID_ENTRY_PROTECTED PASS_SECOND_SPORT_REVERSAL_REJECTED PASS_SECOND_PUBLIC_REVERSAL_REJECTED PASS_FULL_REPLAY_ROLLS_BACK_BOTH_LEDGER_STATES; do
 grep -q "$marker" "$dual_log" || { tail -25 "$dual_log" >&2; rm -f "$dual_log"; exit 1; }
done
rm -f "$dual_log"
echo "BAYU_DUAL_LEDGER_PG17_MODEL=PASS (9 controls)"
echo "BAYU_PG17_ATOMIC_E2E=PASS (5 controls)"
