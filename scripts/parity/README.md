# Shared DEV SQL integrity

The shared DEV database contains the deliberate Admin VIS payment guard from unmerged PR #905. PROD still matches its audited definition. The previous post-merge job treated this registered staging state as unexplained PROD drift and ran generic migrations before checking it.

## Keep parity and integrity distinct

The strict comparator and historical PROD manifest remain unchanged. Both verification commands apply the two exact audited PROD releases; strict parity still rejects DEV's PR #905 definition.

The new `shared-dev:integrity:verify` checks the same 45 pinned functions and 14 pinned triggers, plus the provenance of one registered DEV forward migration. It does not evaluate application compatibility or authorize application deployment or PROD release. Extra DEV helper objects retain the existing comparator's treatment; this is not an audit of every database object.

| Observed state | Shared DEV integrity | Strict PROD parity | Generic migrations |
| --- | --- | --- | --- |
| Pinned objects match; no contradictory staging record | PASS | true | Allowed |
| Exact PR #905 state with complete provenance; all other pinned references unchanged | PASS | false | Held |
| Missing, duplicate, altered, contradictory or unregistered evidence | FAIL | Reported as observed | Blocked |

Successful output always reports `applicationCompatibility: not_evaluated`, `applicationDeploymentAuthorized: false` and `prodReleaseAuthorized: false`.

## Exact registered evidence

The manifest binds the DEV project, function identity, audited predecessor hash, staged function MD5/SHA-256, immutable source commit/path/Git blob, and exact migration history version/name. The source is [PR #905 at 63189653](https://github.com/Travelintrips/Sport-Center-Admin/blob/631896532d08d45c401f3ea4dc84df3564c0efac/artifacts/api-server/migrations/20261209122440_x904_admin_vis_gate_after_verified_pin.sql).

The 1,807-byte SQL fixture is evidence only; it is never executed by this checker. Its SHA-256 is `393c22b4c3f802f664c45d34b83ae6f838c2c9f09c6f4b351ef3fd1264c5ef0e`, and its Git blob is `8e214cec96c296f17d287bcb601c9a765da18cc6`. A targeted LF Git attribute preserves canonical bytes on Windows.

History is queried by expected version OR expected name, then exactly one row and one byte-identical statement are required. Catalog and history are read in one repeatable-read, read-only transaction. Exact history with the old function is contradictory and blocks migration. Recorded provenance does not establish who approved or executed the migration.

## Workflow and connection boundaries

The post-merge job now checks before any mutation. The existing generic migrator runs only when successful integrity, strict parity and explicit migration permission are all true. The registered PR #905 staging state produces `HELD_SHARED_DEV_CANDIDATE` and still receives read-only postflight. No preflight, migration or postflight failure is suppressed.

A path-scoped, same-repository PR check verifies actual DEV before merge. Database credentials are available only to the specific inspection/migration steps, not install hooks or unit tests.

Only the exact DEV direct host or a pooler username bound to that project is accepted. PROD/generic connection variables, URL fragments and query overrides are rejected before creating a client. One optional `sslmode=require|verify-ca|verify-full` is allowed. This prevents PostgreSQL query parameters from overriding host, user, port or read-only startup options.

Repository workflow inspection found no PROD job consuming the DEV post-merge result as release authorization. Hostinger settings are unchanged.

## Validation

Pinned Node 22.23.5 passed **125/125 tests**: 118 new cases and the seven unchanged strict-parity cases. Coverage includes source/history/catalog tampering, duplicates, contradictory rollback, unrelated pinned drift, target rejection, snapshot rollback and failure/success output boundaries. Five connection-parser override cases reproduced the bug before the guard fix. Accepted SSL modes are checked against the installed pg parser without connecting.

Both workflow YAML files parse successfully. Independent source/workflow review found no remaining blocker. Live PR and final post-merge evidence are recorded in the repair pull request.

This repair makes no booking, payment, refund, device command, hosted SQL or PR #905 production-promotion change.

## Audited PROD PR #907 reference (13 December 2026)
PR #907 merged as e7cdf8160496c4d2fec5a8ba8185f45776419bd1 on 9 December and was installed in PROD and subsequently aligned in DEV. Read-only inspection on 13 December proved identical canonical function SHA-256 and MD5, owner (postgres), security-definer setting, search path and execute ACL in both projects. PROD history contains the exact reviewed SQL preceded by the old-hash deployment guard; DEV history matches the reviewed SQL except the final newline. The immutable migration and catalog pins are recorded in audited-x904-reenrollment-20261209.json. No SQL is executed by this change. No other drift is waived; the registered PR #905 staging state remains held, and generic migrations and application/PROD release remain unauthorized in that state.
