# Shared DEV SQL integrity

The shared DEV database contains the registered Admin VIS payment guard from PR #905. PR #912 subsequently installed the same function definition in PROD on 10 December 2026. The older gate recognized only the audited predecessor and reported the forward DEV state as held. The current read-only audit incorporates the exact observed cutover while retaining the original DEV provenance check and all migration/release holds.

## Keep parity and integrity distinct

The strict comparator and historical PROD manifest remain unchanged. The current definition reference adds the exact audited PR #912 cutover after the prior audited PROD overrides. The historical predecessor assessment is retained solely for validating original forward-migration provenance.

The new `shared-dev:integrity:verify` checks the same 45 pinned functions and 14 pinned triggers, plus the provenance of one registered DEV forward migration. It does not evaluate application compatibility or authorize application deployment or PROD release. Extra DEV helper objects retain the existing comparator's treatment; this is not an audit of every database object.

| Observed state | Shared DEV integrity | Strict PROD parity | Generic migrations |
| --- | --- | --- | --- |
| Exact current PR #912 definition hashes and complete PR #905 DEV provenance | PASS | true | Held |
| Historical predecessor, even with no contradictory staging record | FAIL | false | Blocked |
| Missing, duplicate, altered, contradictory or unregistered evidence | FAIL | Reported as observed | Blocked |

Successful output always reports `applicationCompatibility: not_evaluated`, `applicationDeploymentAuthorized: false` and `prodReleaseAuthorized: false`.

## Exact registered evidence

The manifest binds the DEV project, function identity, audited predecessor hash, staged function MD5/SHA-256, immutable source commit/path/Git blob, and exact migration history version/name. The source is [PR #905 at 63189653](https://github.com/Travelintrips/Sport-Center-Admin/blob/631896532d08d45c401f3ea4dc84df3564c0efac/artifacts/api-server/migrations/20261209122440_x904_admin_vis_gate_after_verified_pin.sql).

The 1,807-byte SQL fixture is evidence only; it is never executed by this checker. Its SHA-256 is `393c22b4c3f802f664c45d34b83ae6f838c2c9f09c6f4b351ef3fd1264c5ef0e`, and its Git blob is `8e214cec96c296f17d287bcb601c9a765da18cc6`. A targeted LF Git attribute preserves canonical bytes on Windows.

History is queried by expected version OR expected name, then exactly one row and one byte-identical statement are required. Catalog and history are read in one repeatable-read, read-only transaction. Exact history with the old function is contradictory and blocks migration. Recorded provenance does not establish who approved or executed the migration.

## Workflow and connection boundaries

The post-merge job checks before any mutation. The existing generic migrator condition is unchanged, but current audit results never grant migration permission. The reconciled registered state produces `AUDITED_PR912_DEFINITION_PARITY_HELD` and receives read-only postflight. No preflight, migration or postflight failure is suppressed.

A path-scoped, same-repository PR check verifies actual DEV before merge. Database credentials are available only to the specific inspection/migration steps, not install hooks or unit tests.

Only the exact DEV direct host or a pooler username bound to that project is accepted. PROD/generic connection variables, URL fragments and query overrides are rejected before creating a client. One optional `sslmode=require|verify-ca|verify-full` is allowed. This prevents PostgreSQL query parameters from overriding host, user, port or read-only startup options.

Repository workflow inspection found no PROD job consuming the DEV post-merge result as release authorization. Hostinger settings are unchanged.

## Validation

Pinned Node 22.23.5 passed **125/125 tests**: 118 new cases and the seven unchanged strict-parity cases. Coverage includes source/history/catalog tampering, duplicates, contradictory rollback, unrelated pinned drift, target rejection, snapshot rollback and failure/success output boundaries. Five connection-parser override cases reproduced the bug before the guard fix. Accepted SSL modes are checked against the installed pg parser without connecting.

Both workflow YAML files parse successfully. Independent source/workflow review found no remaining blocker. Live PR and final post-merge evidence are recorded in the repair pull request.

This repair makes no booking, payment, refund, device command, hosted SQL or PR #905 production-promotion change.

## Audited PROD PR #907 reference (13 December 2026)
PR #907 merged as e7cdf8160496c4d2fec5a8ba8185f45776419bd1 on 9 December and was installed in PROD and subsequently aligned in DEV. Read-only inspection on 13 December proved identical canonical function SHA-256 and MD5, owner (postgres), security-definer setting, search path and execute ACL in both projects. PROD history contains the exact reviewed SQL preceded by the old-hash deployment guard; DEV history matches the reviewed SQL except the final newline. The immutable migration and catalog pins are recorded in audited-x904-reenrollment-20261209.json. No SQL is executed by this change. No other drift is waived. The original PR #905 DEV provenance remains required and generic migrations and application/PROD release remain unauthorized.

## Audited PROD PR #912 reference (13 December 2026)

PR #912 merged as `1bac27524d75b3e24f1fddc86a0799c4af42e0bf`. Its documented atomic PROD cutover `20261209193524 / pr912_admin_vis_atomic_cutover_75779c3f` was recorded at 02:35 WIB on 10 December. Read-only inspection on 13 December identified its single recorded statement SHA-256 and the exact DEV history record; the canonical payment-linker MD5/SHA-256 matched in both projects. All 45 tracked function definitions and 14 tracked trigger definitions matched the audited references including PR #907 and PR #912. The immutable evidence pins are in `audited-x904-admin-vis-cutover-20261210.json`.

This is definition parity only. The payment-linker execute ACL differed at observation: DEV had only the owner grant, PROD also had an application-role execute grant. Neither is changed by this audit, and current ACL parity is not evaluated by the definition checker. No automatic migrations, accounting posting, application deployment, physical X904 action or PROD release are authorized. The checker retains the exact historical DEV migration provenance rather than deleting or rewriting history. The reviewed PR #912 batch is not replayed.
