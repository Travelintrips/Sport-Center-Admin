# Separate six-flow DEV staging candidate — 10 December 2026

## Prepared, not executed

Target VPS device: 0891e23a-6a6b-4f8c-a16a-962e888e2014. The parent must supply the published, reviewed 40-character candidate commit before apply. Preparation must not fetch/install/build/start on the VPS. No production application, existing staging service, nginx configuration, hosted database record, hardware, or notification is changed by the plan.

Read-only inspection found loopback port 3223 free. Ports 3217/3218/3219/3221 belong to other services and are reserved. Existing sc-pr905-dev-staging.service stays active on release 0235b604a383b88e7375cd0e763de4f9499332b0. The available root-owned executable /usr/local/bin/scdev737-node is Node22.23.3; pnpm10.33.0 is cached at /root/.cache/node/corepack/v1/pnpm/10.33.0/bin/pnpm.cjs.

## Immutable candidate layout

- Source/build: /opt/sc-sixflow-dev-releases/FULL_SHA.
- New unit only: sc-sixflow-dev-staging.service.
- New DynamicUser state: /var/lib/sc-sixflow-dev-SHA_PREFIX.
- Final nonsecret override: /etc/sport-center-dev-737/sixflow-FULL_SHA.env.
- Bind: 127.0.0.1:3223; no external proxy or firewall change.
- API entry: artifacts/api-server/dev-staging-dist/devStaging.mjs.
- UI artifact: artifacts/sport-center/dist/public/index.html.
- Built artifact hashes: release-artifacts.sha256 in the candidate release.

The old staging releases symlink their whole dependency trees to the sparse checkout. Their @workspace links resolve to old source. The candidate instead performs a fresh, filtered, frozen pnpm10.33.0 installation from the existing cache, offline and without lifecycle scripts; workspace links must resolve within the new release. An absent root packageManager field is accepted; an explicit conflicting version is rejected, while the pinned CLI and frozen lockfile remain mandatory. No shared dependency tree is modified. Cache misses stop preparation; do not silently switch sources or run an existing release's build.

## Runtime restrictions

The unit references the two existing DEV environment files without reading credentials into the build. Its final override fixes development mode, exact revision, loopback binding, all six X904 write/access flags false, all five Sheets flags false, WA_DRY_RUN=true, DB_POOL_MAX=1, and PGOPTIONS enforcing default_transaction_read_only=on and a15-second statement timeout. Production DB/storage, SMTP and unrelated outbound credentials are explicitly unset. The existing DEV storage key is retained for application import; its JWT project/role and DEV URL binding are verified without printing the key. The preflight uses normal TLS certificate verification, with no new certificate-verification bypass.

The existing devStaging entry validates the exact DEV project before importing the application, skips bootstrap/workers/schedulers/seeds and uses payment-mirror verification only. ExecStartPre runs verify-six-flow-dev-readonly.mjs under the same service environment and identity; it refuses startup unless the actual database connection reports read-only by default. Its output contains booleans/error codes only.

Runtime protections retain DynamicUser, separate StateDirectory, MemoryMax768M, ProtectSystem=strict, ProtectHome=true, PrivateTmp=true, NoNewPrivileges=true, UMask0077 and a direct network block for the X904 LAN address. The unit is started only, not enabled at boot.

## Reviewed execution

Run scripts/stage-six-flow-dev-20261210.sh --plan FULL_SHA first. This mode only verifies the pinned tools, free port and absent candidate paths, then prints the plan. It makes no filesystem, network-fetch, database or service changes.

Only after the parent provides the published SHA, run the same script with --apply FULL_SHA. It fetches exactly that commit into a new directory, installs/builds, verifies release-local workspace links, writes only the new environment/unit files, verifies systemd syntax and starts only the candidate. Existing paths are never overwritten. A partial failure is preserved for inspection; do not delete or reuse its immutable path silently.

## Read-only smoke after startup

Verify health/readiness and X-Sport-Center-Revision against the exact commit. Check systemd runtime identity, effective disabled flags, read-only PGOPTIONS, loopback binding, build hashes and old staging service continuity without printing environment values containing credentials.

Use the existing adminBookingDevReadonlySmoke authorization pattern: query an actual active DEV admin_booking account under a read-only connection, then create a short-lived process-local session using its current persisted ID/role. Never invent an Owner account, elevate a role, modify a user, expose the session or imply a password-login test occurred.

Use only safe GET routes admitted by devStagingSafety: anonymous booking ID read denial, authenticated empty future-date booking list, missing-order admin detail/monitoring, and a minimal authorized existing booking read if needed. A returned booking ticket can be reused for its exact booking and a tampered ticket must fail. Assert results in memory and output booleans/counts only; do not log customer fields, proofs, tickets or complete responses. Do not call invoice regeneration, Paylabs inquiry, login mutations, customer notifications, booking/payment creation or hardware actions.

The existing staging request allowlist does not include /wa/status; denial at that outer boundary is not evidence that the underlying status handler was exercised. Full six-path transaction behavior is established by the isolated HTTP/PostgreSQL suite, not by read-only DEV smoke.

## Rollback and remaining gates

Stop only sc-sixflow-dev-staging.service if the candidate fails. Keep its immutable release and scoped logs for diagnosis. Existing sc-pr905-dev-staging and all other services remain untouched. Do not enable a production deployment from this script.

A successful read-only DEV smoke does not prove real customer payment settlement, hardware ACK/scan behavior, historical invoice revocation or repair of SC1851. Those remain separately evidenced/approved release work.
