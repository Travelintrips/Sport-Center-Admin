#!/usr/bin/env bash
# Tests only: never inherit the shared DEV or PROD URL for mutable fixtures.
set -euo pipefail
cd "$(dirname "$0")/../../.."
container="sc-bank-incoming-ci-$$"
password="$(openssl rand -hex 24)"
cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
# Register cleanup only after this command created the unique container.
docker run --rm -d --name "$container" -e POSTGRES_PASSWORD="$password" \
  -e POSTGRES_DB=sc_bank_income_isolated -p 127.0.0.1:55445:5432 postgres:17-alpine >/dev/null
trap cleanup EXIT
ready=false
for i in $(seq 1 40); do
  if docker exec "$container" pg_isready -U postgres -d sc_bank_income_isolated >/dev/null 2>&1 \
      && docker exec "$container" psql -U postgres -d sc_bank_income_isolated -Atqc 'SELECT 1' 2>/dev/null | grep -qx 1; then
    ready=true
    break
  fi
  sleep 1
done
if [ "$ready" != true ]; then echo BANK_INCOME_DISPOSABLE_POSTGRES_NOT_READY >&2; exit 1; fi
url="postgresql://postgres:$password@127.0.0.1:55445/sc_bank_income_isolated"
cd artifacts/api-server
env -u SUPABASE_DATABASE_URL -u ALLOW_DEV_ON_PROD_DB \
  NODE_ENV=test APP_ENV=development NODE_OPTIONS=--experimental-vm-modules \
  SC_BANK_INCOMING_QA_URL="$url" SUPABASE_DATABASE_URL_DEV="$url" DATABASE_URL="$url" \
  node_modules/.bin/jest --runInBand --runTestsByPath src/lib/bankIncomingApproval.realPg.test.ts
echo BANK_INCOMING_REAL_POSTGRESQL17_PASS
