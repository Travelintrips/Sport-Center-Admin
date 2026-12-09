# SC1851 paid-status incident repair — isolated validation

Date: 10 December 2026 (Asia/Jakarta).

## Scope and outcome

The reviewed one-off SQL restores only SC-1851 / booking1887 from
pending_payment to confirmed when its exact paid evidence and incident history
still match. It does not create attendance, identity, machine access, VIS custody,
payments, or financial postings. It remains unapplied to hosted databases.

Final local result: **29/29 PASS**, one suite, zero failures/cancellations/skips,
6.83 seconds. Node22.23.5 and PostgreSQL17.12. The actual SQL file is executed by
the tests; its logic is not duplicated in a JavaScript substitute.

Files:

- scripts/repair-sc1851-paid-status-20261210.sql
- scripts/repair-sc1851-paid-status.fixture.sql
- scripts/repair-sc1851-paid-status.realPg.test.mjs

SQL SHA256 after the journal-line postcondition was added:
2c1f89e6b27d693a2ecc821c11dcf9d12524532aadfa3d701d2ab6f929de0ef7.

## Meaningful coverage

| Cases | Count | Required behavior |
|---|---:|---|
| Success and exact repeat | 2 | Source and canonical mirror become confirmed; all other business fields remain unchanged. One attributable history/audit. Re-execution changes nothing. |
| Financial, booking, or history evidence changes | 10 | Reject wrong order, changed amount/status, unposted outbox, unrelated journal source, unbalanced lines, duplicate receipt, later history, check-in, or an independently confirmed booking without the incident receipt. |
| Conflicting business context | 8 | Reject cancellation, direct/group/payment-scope refunds, legacy/source-array public refunds, existing grant, or existing custody. |
| Partial prior incident receipt | 1 | Reject an audit without its matching required history. |
| Suppressed or unexpected UPDATE effects | 4 | Roll back on zero-row source/mirror UPDATE, unrelated booking-field mutation, or journal-line mutation even when its header is unchanged. |
| Mandatory history/audit failure | 4 | Roll back source and mirror if either INSERT raises or silently returns zero rows. |

Each negative case captures all synthetic business rows before execution and
compares the complete state after rollback, including payments, outbox, journal
headers/lines, history/audit, grants/custody, refunds and device commands. The
positive case also checks an unrelated booking and mirror remain unchanged.

The fixture uses actual inspected enum labels and relevant PostgreSQL types.
Its status cascade and refund guards reproduce the inspected production trigger
semantics. Unrelated product columns/constraints are deliberately omitted.
Contact and identity values are synthetic; no production customer rows were
copied.

## Execution and isolation

Run from the repository root with Node22:

    SC1851_REPAIR_TESTS=enabled \
    SC1851_REPAIR_TEST_DATABASE_URL=postgresql://postgres:pipeline_ci_only@127.0.0.1:55444/sc1851_repair_isolated \
    node --test scripts/repair-sc1851-paid-status.realPg.test.mjs

The runner resolves pg through the installed API package. It rejects every target
except PostgreSQL on 127.0.0.1:55444, userpostgres, exact database
sc1851_repair_isolated, with no query or fragment overrides. It verifies PG17 and
the actual database/session role before creating synthetic tables.

It creates only that dedicated database if absent. It never resets the central
pin700 fixture or changes global role attributes. Final cleanup drops and checks
the absence of its synthetic schema/tables, then closes its connection. The empty
dedicated database remains for later idle-cluster cleanup; GitHub's service is
ephemeral.

Initial business assertions also passed, but an attempted DROP DATABASE hook
waited on PostgreSQL IPC/CheckpointDone and exceeded its cleanup deadline. The
cancelled disposable database was subsequently removed successfully. Cleanup was
narrowed to synthetic objects within the isolated database to avoid requiring
shared-cluster checkpoint work while parallel suites run. The final fresh-database
run above completed successfully, including cleanup.

Local evidence log:
C:\Users\user\sc-six-flow-repair-evidence-20261210\sc1851-repair-pg17-tests-pass.log

## Review and application boundary

Independent source review found no blocking issue in the intended one-off path.
It confirmed row locks, exact financial/history guards, absence checks,
transactional mirror/history/audit, idempotence, and attribution to the database
session rather than an impersonated application user.

The coordinating review additionally required unchanged journal lines. The SQL
now compares their before/after rows, and an injected mutation test proves rollback.

The SQL cannot establish the Supabase project from row contents alone. Its exact
evidence could exist in a clone, so selecting PROD nzdweipzckfszczzqtuw through the
authorized connection/tool remains an execution prerequisite. Tests establish
local transactional behavior; they do not apply or authorize a hosted correction.
