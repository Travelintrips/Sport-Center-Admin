# SC958 read-only preview candidate (not deployment authorization)

The optional launcher mode is intended for a separate **loopback-only** service. It is off by default and requires all of the following in addition to existing DEV launcher safeguards:

```dotenv
SC_DEV_READONLY_PREVIEW=true
SC_DEV_DATE_CORRECTION_QA_ENABLED=false
NODE_ENV=development
APP_ENV=development
PORT=3240
HOST=127.0.0.1
PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=15000"
DB_POOL_MAX=1
WA_DRY_RUN=true
```

The mode permits only a narrow GET/HEAD allowlist for health, current auth session, booking and facility reads. All mutation methods, login/logout, invoice operations, sync, upload and device operations are denied before the application. Existing auth still applies. New login and full admin page functionality are not promised.

Startup checks actual PostgreSQL settings before marking readiness. The isolated CI creates a disposable fixture database and proves the HTTP guard and read-only transaction rejection even when a synthetic role holds write privileges. It builds the actual dev launcher; it does not start that launcher against shared DEV.

**Hold:** default_transaction_read_only is configurable by a database session and is not equivalent to a role without write privileges. Shared CST-DEV roles were found to have effective write grants. Do not expose this candidate on the shared DEV website until independent review, verified least-privilege connection, actual route/auth checks, protected ingress, backup and rollback are complete. No database grant, RLS policy, invoice, live service, production, main branch or Nginx changes are part of this candidate. The disposable CI fixture is the only database written.
