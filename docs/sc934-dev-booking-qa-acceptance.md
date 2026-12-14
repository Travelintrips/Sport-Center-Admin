# SC #934: scoped DEV booking readiness

Status: source-only review; no migration, runtime cutover, OTP, or PROD action.

## Observed baseline

- Main and isolated candidate: 7c76b3e60d982e757600d38eaab2d55afa14d4b2.
- Both DEV booking listeners returned HTTP 500 for Court A availability on 2026-12-15; PROD returned 200 and 18 slots.
- Actual CST-DEV booking writer catalog: RLS enabled on sport_center.blocked_schedules, no applicable policies, no SELECT/INSERT/UPDATE/DELETE or column read grants.
- Both current DEV listeners deny public checkout endpoints (403). This is an intentional default staging boundary, not a production route regression.
- CI #3302 and its 298/298 isolated Gym pipeline remain valid evidence for the reviewed main snapshot, not physical-device certification.

## Availability: minimum scope for authorized DBA review

The existing route and booking collision checks are correct. Do not skip the blocked-schedule query or treat a denied read as an empty result. The existing application selects the seven columns of sport_center.blocked_schedules: id, facility_id, date, start_time, end_time, reason, created_at.

A separately approved DEV provisioning change should give the existing dedicated booking runtime only the required column SELECT privileges and an explicit SELECT-only policy scoped to that runtime identity. Confirm the exact CST-DEV project through the established managed administrator process; a role name or database name alone does not prove the environment. Verify the login role is not a superuser, table owner or BYPASSRLS role. Preserve the RLS setting and all existing grants and policies. No new public/anonymous/authenticated access, no write privilege, no new role membership, and no changes to shared OTP identities. Keep the change outside automatic production migrations. Review the exact proposed DDL and rollback separately before any live change.

Required acceptance: a synthetic blocked row is visible to the intended scoped login, an unrelated principal cannot read it, and writes are denied. Verify the true database decision rather than accepting an empty RLS-filtered result as success. Availability must return 200 with the blocked interval unavailable, adjacent slots available, and no new booking/payment rows. Test on an isolated database before controlled DEV readback. Maintain 500 on denied reads; do not disguise a security failure as availability.

## Exact proposal for independent review

The separate file `scripts/sql/sc934-dev-blocked-schedules-read-scope.sql` is a
non-automatic DEV provisioning proposal. It does not run as a startup migration.
It checks the observed role/table/column/ACL baseline, grants only the seven
required SELECT columns to the existing dedicated writer, and retains RLS with a
SELECT-only policy restricted to the direct runtime login. The role names and
catalog assertions are not substitutes for verification of the actual CST-DEV
project by the established managed administrator connection.

Before applying, an independent DBA must confirm the schedule reason field is
appropriate for the existing public availability response, the direct login
identity matches the application connection, the expected baseline still holds,
and no other authority has been introduced. Owner authorization must identify
the reviewed change and target. The transaction must fail closed on baseline or
postcondition mismatch. A rollback must remove only the newly introduced policy
and the exact new column grants after verifying that they still match this
change; do not revoke unrelated rights or drop existing policies. Verify with
the actual dedicated runtime and a negative principal. No authorization to
execute this proposal is implied by merging it.

## Mandiri: keep the default staging boundary

The existing DEV allowlist tests now explicitly record denial of public facility, identity-routing, proof-scan, and booking endpoints. Do not use another service or direct database write to bypass this. A separately reviewed isolated QA path must demonstrate synthetic data, no actual bank/QRIS settlement, no external WA, no real device commands and no cross-environment credentials. Existing real HTTP/isolated database tests cover public PIN and VIS logic. They do not prove those routes are enabled at the shared DEV origin.

Before any new public QA route is admitted, review its exact method, authorization and capability boundaries, downstream storage/notification/payment effects, and data isolation. Preserve existing default restrictions and add negative tests. Do not enable all public endpoints as a shortcut.

## Delivery order

1. Regression proof for unchanged availability and staging safety (this source-only review).
2. Authorized scoped DEV database read provisioning with positive and negative evidence.
3. Reviewed mandiri QA profile and exact revision frontend/API alignment.
4. Six distinct controlled DEV end-to-end results; physical X904 acceptance and any PROD promotion remain separate.

No financial or physical device action is authorized by this document.
