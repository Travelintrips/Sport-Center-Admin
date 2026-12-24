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

The isolated projection serves only health/readiness and the dedicated fixture page/API. It does not accept the ordinary admin session or use browser storage. Configure a designated synthetic identity with `SC_DEV_READONLY_PREVIEW_ADMIN_ID` and the explicitly scoped account status `preview_only` (ordinary admin sessions reject this status). Disabled or active identities cannot use the projection. The operator generates a cryptographically random 32-byte hexadecimal token, supplies only its SHA-256 digest in `SC_DEV_READONLY_PREVIEW_TOKEN_SHA256`, and sets `SC_DEV_READONLY_PREVIEW_EXPIRES_AT` to an epoch-millisecond deadline no more than 15 minutes ahead. Enter the token into the preview page; it is held only in memory and is not a normal login. Never put the token in a URL, source, command-line argument or logs. Use a dedicated isolated browser origin over verified HTTPS or a local SSH tunnel, not the existing admin origin. No account activation or service changes are authorized by this document.

Startup checks actual PostgreSQL settings before marking readiness. The isolated CI creates a disposable fixture database and proves the HTTP guard and read-only transaction rejection even when a synthetic role holds write privileges. It builds the actual dev launcher; it does not start that launcher against shared DEV.

**Hold:** default_transaction_read_only is configurable by a database session and is not equivalent to a role without write privileges. Shared CST-DEV roles were found to have effective write grants. Do not expose this candidate on the shared DEV website until independent review, verified least-privilege connection, actual route/auth checks, protected ingress, backup and rollback are complete. No database grant, RLS policy, invoice, live service, production, main branch or Nginx changes are part of this candidate. The disposable CI fixture is the only database written.
