#!/usr/bin/env bash
# Approved disposable sandbox only. No live DB, gateway, X904 or worker connection.
set -euo pipefail
cd -- "$(dirname -- "$0")"
[[ $# == 1 && -f "$1" ]] || { echo "Usage: $0 /absolute/path/to/exact-upstream-ddl.sql"; exit 2; }
source_ddl=$(realpath "$1")
echo '1bcbf255e16c0e33c115bf229ee2e4e8997c3603ff5d6fb58ee840187651f655  '"$source_ddl" | sha256sum --check --status
echo "SOURCE_BLOB=b96461266a15745b1ec6aeebef5cb8d195f071ca SOURCE_SHA256=1bcbf255e16c0e33c115bf229ee2e4e8997c3603ff5d6fb58ee840187651f655"
docker image inspect postgres:17-alpine >/dev/null
tmp=$(mktemp -d)
name=sc-x904-qa-app-fixture-${tmp##*.}
cid=''
cleanup() {
  code=$?
  if [ -n "$cid" ]; then docker rm -f "$cid" >/dev/null 2>&1 || code=1; fi
  if docker container inspect "$name" >/dev/null 2>&1; then echo CLEANUP_CONTAINER_FAILED; code=1; fi
  rm -rf -- "$tmp"
  if [ -e "$tmp" ]; then echo CLEANUP_TEMP_FAILED; code=1; fi
  echo "MAPPING_CLEANUP_EXIT=$code"
  exit "$code"
}
trap cleanup EXIT
cid=$(docker run -d --pull=never --name "$name" --network none --read-only --cpus 0.5 --memory 512m --pids-limit 128 --security-opt no-new-privileges --tmpfs /var/lib/postgresql/data:rw,nosuid,size=384m --tmpfs /var/run/postgresql:rw,nosuid,size=16m --tmpfs /tmp:rw,nosuid,size=32m -e POSTGRES_DB=x904_qa_mapping_fixture -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine)
docker inspect --format '{{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.HostConfig.Privileged}} {{len .HostConfig.Binds}} {{len .HostConfig.PortBindings}}' "$cid" | grep -qx 'none true false 0 0'
for i in $(seq 1 40); do
 if docker exec "$cid" pg_isready -q -U postgres -d x904_qa_mapping_fixture && docker exec "$cid" psql -XqAt -U postgres -d x904_qa_mapping_fixture -c 'SELECT 1' >/dev/null 2>&1; then break; fi
 sleep 1
done
echo "ISOLATION=network_none,readonly_root,zero_host_binds,zero_ports,no_privileged"
date -u '+START_UTC=%Y-%m-%dT%H:%M:%SZ'
cat fixture-bootstrap.sql "$source_ddl" mapping-fixture.sql | docker exec -i "$cid" psql -Xq -v ON_ERROR_STOP=1 -U postgres -d x904_qa_mapping_fixture >"$tmp/setup.log" 2>&1 || { echo FIXTURE_SETUP_FAILED; exit 1; }
node run-x904QaMappingApp-fixture.mjs "$cid"
date -u '+END_UTC=%Y-%m-%dT%H:%M:%SZ'
