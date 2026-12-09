# X904 DEV directory: read visibility and real group evidence

Date: 9 December 2026 (Asia/Jakarta).

## Why this change is needed

The user compared the PROD and DEV X904 directories. Both showed 110 enrolled identities, but DEV showed 0 verified members, 6 indicative nonmembers and 104 unidentified users, with no SDK group snapshot. This does not establish that DEV can activate a card or open a door.

Authenticated runtime inspection of release `631896532d08d45c401f3ea4dc84df3564c0efac` confirmed that the LAN directory returned 110 identities, while membership mapping, reconciliation, capabilities and group-status GETs returned `DEV_STAGING_OPERATION_DISABLED`. DEV also had zero group snapshots.

The canonical DEV membership table contains 7 rows and 3 mapping rows, of which 2 reference existing memberships with verified status. The exact completed-roster reconciliation returns 110 rows and **zero verified membership mappings within that roster**. DEV therefore must not inherit PROD's 39 verified-member classification.

## Application changes

- Permit exactly five authenticated GET/HEAD paths through the DEV boundary: member mapping, cross-system reconciliation, capabilities, stored group status and observed ADMS PINs.
- Permit stored group snapshots to owner/admin/super_admin while retaining independent owner/write gates, all six disabled physical-control flags, and all staging POST restrictions.
- Read groups independently of write capability.
- Require a verified mapping and an existing canonical membership before showing a verified-member label; use that member's status.
- Use only the completed LAN roster for reconciliation and identity correlation.
- Reject incomplete or malformed SDK snapshots, stale/future evidence, identity mismatch and disabled Group 1 as evidence of current permitted access.
- Show source timestamps, partial read failures, absent evidence and read-only control mode. Stale matched groups remain explicitly historical.
- Clarify that ACK plus readback verifies an access **change**; a read-only observation does not require creating a command.

The SDK group collector does not read UID. The API correlates PIN/name/role with the stored completed LAN roster. This is not the independent UID attestation required before a physical write.

## DEV group evidence publisher

The existing VMSC collector and publisher are PROD-bound. This change adds a separate, default-plan-only DEV installation under `C:\\SportCenter-X904-Gateway\\dev\\access-snapshot`.

The collector preserves the shared device mutex, authenticated SDK reads and actual serial check. It verifies an independent device user count before and after enumeration. The cycle has a bounded child-process tree and does not install a scheduled task.

The publisher uses the verified DEV tenant/pooler, full TLS certificate verification, a pinned official CA and a separate CurrentUser DPAPI machine credential. Plaintext credentials are not committed.

The existing session-user-bound native publication function is retained. A dedicated wrapper schema grants the machine identity only the intended publication entry point, without business-schema usage or role inheritance. It validates exact metadata shape and freshness and records the actual observation timestamp atomically on the newly inserted snapshot. The role starts NOLOGIN until controlled credential provisioning.

A native DEV privilege audit found no PUBLIC relation privileges or reachable PUBLIC security-definer functions in accessible non-system schemas. The snapshot table has no noninternal triggers.

## Local validation

- 133 focused directory checks: 84 DEV boundary, 29 real-auth HTTP, 20 display-state cases.
- 170 combined unit/regression checks passed after integrating main's refund work.
- 207/207 actual PostgreSQL 17 HTTP/trigger/RLS/worker/refund integration cases passed, with no skipped cases.
- 34/34 publisher permission, input-validation and PowerShell guard checks passed in an isolated PostgreSQL 17 cluster using real login sessions.
- Independent harmless-process tests verified ordinary child completion and timeout termination of both child and grandchild.
- API/frontend type checks, API DEV build, frontend production build and prerender passed. The final clock-helper edit received an additional API type check.
- The isolated SQL clock restored original function OID 1299 and definition hash `cf3312e546e8ed60e1a632bb2014035b`; `now() = transaction_timestamp()` was verified after restoration.
- Independent source review passed for the read boundary, group publisher, merge resolutions, clock fixture and protected machine-secret provisioner.

Main integration retains commit `ac76dc5caf7cfba4fb2e87775d5716851f8ae293` (PR #910) and the earlier PR #905 payment/access changes. Only the necessary worker/test conflicts were resolved. The app's physical-control flags and startup isolation remain unchanged.

The original failed runs are retained separately. They exposed test-fixture incompatibilities when combining the existing access controls with the newly merged refund tests. The final fixtures perform the required HTTP handover, respect the existing current-day VIS policy and preserve genuine PostgreSQL transaction-time semantics for financial tests. No production policy or accounting assertion is weakened.

## Initial CI correction

The first consolidated head, `4b6f6c138876bcdeef9157b0dcc053edcdf41203`, passed the 207-case PostgreSQL pipeline, six Sport Center CI jobs, isolated build and DEV smoke. Two workflows stopped on the same pre-existing source-string assertion: a comma-space difference in the unchanged `bookingEligible` expression. The assertion now accepts whitespace while requiring the same statuses and expression. No production code changed. The exact affected workflow gate passed 16/16 locally, and the associated reservation contract passed 20/20; original failed CI runs remain available.

## Native DEV read verification before rollout

The exact candidate SQL was executed inside a read-only transaction as the existing `sc_booking_dev_737` runtime role, using verified TLS:

| Query | Returned rows | Existing verified mappings in result |
| --- | ---: | ---: |
| Member mapping | 3 | 2 |
| Completed-roster reconciliation | 110 | 0 |

Query SHA-256 values:

- Mapping: `897b4d432c453191a4449b004a580cbe0b28e03c683b4c0a7e25febc20c40155`.
- Reconciliation: `4038769b71883dca8dcb6507421a3ded586d70b9894a43c4f4b5704b00db0195`.

The new refund tables already exist in DEV, with runtime SELECT and RLS enabled. This work does not apply their migrations. The staging entrypoint, environment guard, verified-migration startup path and build entrypoint remain unchanged by the main-branch integration.

## Rollout acceptance and limits

This document records pre-rollout source validation. Exact-revision CI, DEV deployment and actual hardware-read results are recorded in the current section of PR #905 after they occur.

Required live checks include normal admin authentication, all intended reads, denied unauthenticated requests, denied physical writes, exact served release assets, real SDK census and VIS006 group observation, unchanged business fingerprints and unchanged installed PROD reader files.

A group snapshot proves what the device reported at its observation time. It does not prove activation, a new card scan, door opening, physical handover or financial posting. No synthetic ACK, scan or group state may substitute for those checks.
