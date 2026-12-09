# Automatic X904 re-enrollment staging

## Why this change is needed

The existing worker already detects a qualifying deleted/re-enrolled ordinary
PIN and suspends the new device identity. Its completed automatic command is
then passed to x904_stage_new_nonmember_candidate(uuid). The old function
cannot replace a verified registry row belonging to a different UID, leaving
the new identity unable to pass the existing booking identity checks.

This migration extends only that existing function. The worker, booking
routes, payments, device-command creation, RLS and function ACL stay unchanged.

## Accepted transition

The additional branch requires a verified, nonrevoked old registry row and
a different UID in the current enrollment. A rename with the same UID is
not treated as re-enrollment. Manual and arbitrary command sources remain
rejected; only AUTO_NEW_ORDINARY_USER_DEFAULT_SUSPEND is accepted.

The function rechecks the automatic service actor and completed leased ACK,
matching UID/count/group/readback, payload-bound first/preceding snapshots,
the old identity's last presence, at least two recent consecutive absence
snapshots, and continuity of the new identity through a fresh Group-2
snapshot after the ACK. It binds UID evidence to the latest completed LAN
inventory, rather than inferring UID from access-snapshot JSON.

The six-minute gap means first new observation minus last old presence,
matching the existing worker. Consecutive checked observations must be no
more than ten minutes apart. The last three absence observations bound the
extra absence scan; the first new observation and command must be within
the existing 75-minute processing window.

## Atomicity and authorization

The uncommon replacement branch acquires NOWAIT table locks and re-reads its
evidence. If another writer holds a conflicting lock, it returns false for
a later worker retry. It requires READ COMMITTED so a frozen earlier snapshot
cannot bypass current conflict checks. The ordinary new/matching identity
paths retain their existing behavior without these additional table locks.

The exact old registry row is updated, new verification timestamps are set,
and the complete before/after identity is inserted into audit_logs with action
x904_nonmember_identity_reenrolled. Audit failure rolls back the update.
Replay creates no second audit. No grants, bookings, payments, machine logs,
or device commands are created or reassigned by this function.

The migration requires the existing postgres-owned security-definer function
with no PUBLIC execution grant, and CREATE OR REPLACE preserves its ACL.
The session-user restriction and locked search_path remain unchanged.

## Conservative limits

Protected member/admin PINs and fixed VIS PINs are excluded. Any member
mapping, historical grant row, inflight/later command, or duplicate current
UID/name blocks replacement. In particular, this does not automatically
transfer or reactivate paid access from a previous owner.

The existing worker's detection window and Group-1 requirement remain:
already-suspended manual enrollments and old commands outside its retry
window are not newly handled by this migration.

## Verification

On 2026-12-09 the actual function passed 101 tests with synthetic fixtures
in PostgreSQL 17.12 on ALMANO, loopback 127.0.0.1:55492, database
x904_stage_reenrollment_isolated. Tests execute as sport_center_app and cover
new identity, matching review/verified identity, valid reuse, same-name UID
change, source/actor/ACK restrictions, history and freshness, protected PINs,
all grant states, frozen transaction isolation, audit failure rollback,
concurrent callers, nonblocking writer conflicts, unchanged owner/ACL/search
path, and absence of unrelated writes.

CI runs the same PostgreSQL test suite in the existing disposable PostgreSQL
job. Existing HTTP, booking, payment and worker regression jobs remain enabled.

The test runner only accepts its fixed disposable database on loopback,
refuses an existing sport_center schema, and needs X904_TEST_PSQL,
X904_TEST_PORT (default 55492), and PGPASSWORD supplied locally.
The fixture roles sport_center_app and x904_stage_untrusted_test must exist.
CI may also supply the exact GitHub PostgreSQL service-container ID. The
runner inspects that running local Docker container, checks its image and
published port, and accepts only its verified private server address while
the client destination remains fixed at 127.0.0.1.
No production connection string or production fixture data is used.

## Rollback

Restore the function body from the existing
20261110_x904_stage_new_nonmember_candidate_fn.sql migration. Preserve audit
rows and corrected identities: a code rollback does not undo recorded
identity history or reassign identities to their previous owners.
