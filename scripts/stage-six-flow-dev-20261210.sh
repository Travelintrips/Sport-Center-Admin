#!/usr/bin/env bash
# Separate immutable DEV release. Default is a read-only plan.
set -euo pipefail
mode="${1:---plan}"
revision="${2:-}"
[[ "$mode" == "--plan" || "$mode" == "--apply" ]] || { echo "Usage: $0 [--plan|--apply] FULL_COMMIT_SHA" >&2; exit 2; }
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || { echo "An exact published 40-character commit SHA is required." >&2; exit 2; }

node_bin=/usr/local/bin/scdev737-node
pnpm_cli=/root/.cache/node/corepack/v1/pnpm/10.33.0/bin/pnpm.cjs
store_dir=/root/.local/share/pnpm/store/v10
release="/opt/sc-sixflow-dev-releases/$revision"
unit=sc-sixflow-dev-staging.service
unit_file="/etc/systemd/system/$unit"
state="sc-sixflow-dev-${revision:0:12}"
override="/etc/sport-center-dev-737/sixflow-$revision.env"
port=3223

[[ -x "$node_bin" && -f "$pnpm_cli" ]] || { echo "Pinned Node/pnpm cache is unavailable." >&2; exit 1; }
[[ "$("$node_bin" --version)" == v22.* ]] || { echo "Node 22 required." >&2; exit 1; }
[[ "$("$node_bin" "$pnpm_cli" --version)" == 10.33.0 ]] || { echo "pnpm 10.33.0 required." >&2; exit 1; }
[[ -z "$(ss -H -ltn "sport = :$port")" ]] || { echo "Loopback candidate port is occupied." >&2; exit 1; }
[[ ! -e "$release" && ! -e "$unit_file" && ! -e "$override" ]] || { echo "Candidate path already exists; refuse to overwrite." >&2; exit 1; }
[[ -f /etc/sport-center-dev-737/api.env && -f /etc/sport-center-dev-737/pr905-staging.env ]] || { echo "Existing DEV environment files are unavailable." >&2; exit 1; }

printf 'Mode: %s\nRevision: %s\nRelease: %s\nUnit: %s\nLoopback port: %s\n' "$mode" "$revision" "$release" "$unit" "$port"
if [[ "$mode" == "--plan" ]]; then
  echo "Plan only: no fetch, install, build, filesystem writes, service changes or database connection."
  exit 0
fi
[[ "$(id -u)" == 0 ]] || { echo "Apply requires the authorized VPS administrator." >&2; exit 1; }

# Build receives no environment-file credentials and cannot reuse another
# release's @workspace source symlinks. No shared node_modules is modified.
unset DATABASE_URL SUPABASE_DATABASE_URL SUPABASE_DATABASE_URL_DEV SUPABASE_DATABASE_URL_PROD
unset SUPABASE_SERVICE_ROLE_KEY SUPABASE_SERVICE_ROLE_KEY_DEV SUPABASE_SERVICE_ROLE_KEY_PROD
unset SMTP_FROM SMTP_USER SMTP_PASS SMTP_PASSWORD GOOGLE_SERVICE_ACCOUNT_JSON OPENAI_API_KEY
export PATH="/root/.nvm/versions/node/v22.23.3/bin:/usr/local/bin:/usr/bin:/bin"
export NODE_ENV=development APP_ENV=development SKIP_SECRET_MANAGER=true
umask 022
install -d -m 0755 /opt/sc-sixflow-dev-releases
mkdir "$release"
git -C "$release" init -q
git -C "$release" remote add origin https://github.com/Travelintrips/Sport-Center-Admin.git
git -C "$release" fetch --depth=1 origin "$revision"
[[ "$(git -C "$release" rev-parse FETCH_HEAD)" == "$revision" ]] || { echo "Fetched revision mismatch." >&2; exit 1; }
git -C "$release" checkout -q --detach "$revision"
cd "$release"
declared_manager="$("$node_bin" -p "(JSON.parse(require('fs').readFileSync('package.json','utf8')).packageManager ?? '').split('+')[0]")"
[[ -z "$declared_manager" || "$declared_manager" == pnpm@10.33.0 ]] || { echo "Repository package manager does not match." >&2; exit 1; }
test -s pnpm-lock.yaml
"$node_bin" "$pnpm_cli" --filter @workspace/api-server... --filter @workspace/sport-center... install --offline --frozen-lockfile --ignore-scripts --store-dir "$store_dir"
for workspace in lib/db lib/api-zod; do
  [[ "$(readlink -f "artifacts/api-server/node_modules/@workspace/${workspace##*/}")" == "$release/$workspace" ]] || { echo "Workspace source escaped candidate release." >&2; exit 1; }
done
"$node_bin" artifacts/api-server/build.mjs --dev-staging
BASE_PATH=/ "$node_bin" "$pnpm_cli" --filter @workspace/sport-center run build
test -s artifacts/api-server/dev-staging-dist/devStaging.mjs
test -s artifacts/sport-center/dist/public/index.html
git diff --exit-code -- pnpm-lock.yaml
sha256sum artifacts/api-server/dev-staging-dist/devStaging.mjs artifacts/sport-center/dist/public/index.html > release-artifacts.sha256

# A final nonsecret override wins over both existing EnvironmentFiles.
# PGOPTIONS applies to every new node-postgres connection, including startup.
install -m 0600 /dev/null "$override"
cat > "$override" <<ENV
NODE_ENV=development
APP_ENV=development
SKIP_SECRET_MANAGER=true
ALLOW_DEV_ON_PROD_DB=false
HOST=127.0.0.1
PORT=$port
APP_URL=http://127.0.0.1:$port
SC_DEV_REVISION=$revision
DB_POOL_MAX=1
PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=15000"
NODE_OPTIONS="--max-old-space-size=512"
GYM_X904_DEVICE_SERIAL=TDBD234200545
GYM_X904_NONMEMBER_ACCESS_ENABLED=false
GYM_X904_MANUAL_ACCESS_ENABLED=false
GYM_X904_USER_WRITE_ENABLED=false
GYM_X904_AUTOMATIC_COMMANDS_ENABLED=false
GYM_X904_AUTOMATIC_ACCESS_ENABLED=false
GYM_X904_NEW_USER_DEFAULT_SUSPEND_ENABLED=false
SHEETS_PAYMENT_EVENTS_ENABLED=false
SHEETS_BOOKING_AUTO_ENABLED=false
SC_INCOME_SHEETS_SYNC_ENABLED=false
SC_FINANCE_TEST_SHEETS_ENABLED=false
SC_KASBON_POOL_SYNC_ENABLED=false
WA_DRY_RUN=true
ENV
cat > "$unit_file" <<UNIT
[Unit]
Description=Sport Center six-flow immutable DEV read-only candidate
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
DynamicUser=yes
StateDirectory=$state
StateDirectoryMode=0700
WorkingDirectory=/var/lib/$state
EnvironmentFile=/etc/sport-center-dev-737/api.env
EnvironmentFile=/etc/sport-center-dev-737/pr905-staging.env
EnvironmentFile=$override
UnsetEnvironment=DATABASE_URL SUPABASE_DATABASE_URL SUPABASE_DATABASE_URL_PROD SUPABASE_SERVICE_ROLE_KEY SUPABASE_SERVICE_ROLE_KEY_PROD SMTP_FROM SMTP_USER SMTP_PASS SMTP_PASSWORD GOOGLE_SERVICE_ACCOUNT_JSON GOOGLE_APPLICATION_CREDENTIALS OPENAI_API_KEY
ExecStartPre=$node_bin $release/scripts/verify-six-flow-dev-readonly.mjs
ExecStart=$node_bin $release/artifacts/api-server/dev-staging-dist/devStaging.mjs
Restart=on-failure
RestartSec=5
TimeoutStopSec=15
MemoryMax=768M
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
IPAddressDeny=192.168.100.185/32
UMask=0077
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
UNIT
chmod 0644 "$unit_file"
systemd-analyze verify "$unit_file"
systemctl daemon-reload
systemctl start "$unit"
systemctl show "$unit" --property=ActiveState,SubState,MainPID,ExecStart,MemoryCurrent
echo "Candidate started without enabling boot startup. Run the separate read-only smoke."
echo "Rollback affects only this candidate: systemctl stop $unit"
