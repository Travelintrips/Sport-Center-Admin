# Six Gym flow repair — 10 December 2026

## Scope

This candidate integrates PR905 head `0235b604a383b88e7375cd0e763de4f9499332b0` with main `56be3a1c5c2ef039a7223279ecd52016dc66eec9`, then repairs findings F01–F07 from the 9 December six-flow audit. The integration base is `acc4cae2f8e2807b07fdbfeff63d2bd6043b54d1`.

The six paths are ordinary Gym nonmember booking by Admin, Admin Lapangan (`admin_booking`), and a guest without login, each using PIN or VIS. Admin Lapangan is an account role, not a court facility. Its independent Admin/Finance payment confirmation remains required.

## Repaired behavior

| Finding | Change |
| --- | --- |
| F01 paid booking downgraded by stale WA approval | Transaction locks the action token and current booking; stale, paid, used, refunded, group and invoice contexts are rejected. Token consumption, booking, history, mandatory audit, cancellation and next proof capability commit together. Notification failure after commit cannot falsely report a failed decision. |
| F02 public booking disclosure | Current account ownership/operator authorization or a signed scoped read ticket protects booking detail/status/history/QR/invoice and adjacent routes. A read ticket cannot retrieve proof-upload authority or authorize a write. Guest proof links remain usable; email/name/phone alone do not establish account ownership. |
| F03 rejected old receipt hides real money | Distinct confirmed receipts are aggregated in integer cents. Replacement, DP and balance payments show confirmed and remaining amounts independently of booking lifecycle status. |
| F04 ordinary Gym bypasses identity | Staff and guest navigation use the identity-aware checkout. API rejection covers ordinary current/future generic and recurring Gym entries, and the legacy Sport Center endpoint. Historical, company, AP and event workflows keep their existing rules. |
| F05 unpaid cancellation holds PIN/VIS | Preserves PR905 atomic release of untouched unpaid reservations and its reuse regressions. |
| F06 future/pre-opening payment becomes stuck | Unactivated verified pending grants wait until the booked WIB day/opening time. Existing review holds are not promoted. Expiry and revocation retain their guarded closing behavior. |
| F07 Admin VIS lacks custody gate | Preserves PR905 physical handover/return path. If grant verification updates no row after custody insertion, the complete transaction rolls back instead of leaving a false collected record. |

### Additional payment race found during verification

The real HTTP/PostgreSQL receipt tests exposed an existing route defect: the WA proof route selected only facility.name, then called a Gym classifier that also requires bookingMode. Older web Gym bookings could therefore enter legacy OCR auto-confirmation.

The projection now includes the required fields, and canonical Gym facility 6 is explicitly excluded from legacy OCR auto-confirmation. A matching OCR result still leaves the receipt pending for Finance. Slow OCR/enrichment runs outside the persistence transaction; locked current booking/payment inputs must still match before receipts, allocations, history, proof-token use and status are committed.

## Local verification on DELL

Pinned Node22.23.5, pnpm10.33.0 and isolated PostgreSQL17.12. Fresh workspace dependency links point into this candidate. No live booking, money movement, device command or customer notification was used as a test.

| Verification | Observed result |
| --- | --- |
| API general regression | 158 suites, 1,162 passed, 0 failed, 314 explicitly skipped |
| Real HTTP/PG17 integrated pipeline | Full run: 296/298 passed. The two failures were newly added fixture assumptions, corrected without runtime changes; the complete six-case privacy group then passed6/6. Thus all298 distinct cases have passing local evidence across the full and targeted runs. A fresh full run on the published SHA remains a CI gate. |
| Payment receipt/cancellation/Finance races | 22/22 passed; included in the final integrated full run |
| WA approval concurrency/finality | 33/33 passed; included in the integrated run |
| Gym entry/API rejection cases | 29/29 passed; included in the integrated run |
| Worker timing/lifecycle PG17 suite | 57/57 passed, including14 new timing cases |
| Focused privacy/receipt/ticket/PDF regressions | 60/60 passed across five suites |
| Navigation helper | 15/15 passed |
| Rendered React navigation on desktop/mobile | 7/7 passed with synthetic intercepted API; no business writes |
| SC1851 one-off SQL | 29/29 passed, including evidence drift, exact replay, suppressed updates and mandatory audit/history rollback |
| Legacy PDF migration | 26/26 isolated adapter tests passed, including disk-state crash recovery and connection target guards |
| API/UI noEmit | Both passed |
| API, DEV-staging API, UI production build and prerender | All exited0 |
| Whitespace check | Passed |

The original proof-link fixture now proves: duplicate pending proof is rejected; real Finance rejection succeeds; the same original guest proof capability can then be used again. The email fixture supplies an optional synthetic email explicitly and proves that matching it confers no ownership through either booking-list alias.

External OCR, file transport and physical ACKs in the local pipeline are simulated boundaries. The incoming accounting projection is stubbed there; refund ledgers and relevant database finality guards execute in PostgreSQL. Local simulated ACKs do not certify a physical door cycle.

## Release prerequisites

A separate immutable DEV staging instance must serve the final published SHA, with its own dependency links and loopback port. Preserve the concurrent PR905 and refund staging services. Keep all six X904 controls and five Sheets controls false, WA dry-run true, and database read-only for runtime smoke.

Current PROD needs these reviewed SQL prerequisites, selected from the integrated PR905 history:

1. `20261110_admin_booking_vis_initial_pending_rls.sql`
2. `20261110_admin_vis_physical_handover_return_rls.sql`
3. `20261110_admin_vis_rls_match_outer_booking.sql`
4. `20261209122440_x904_admin_vis_gate_after_verified_pin.sql`

The superseded `20261110_admin_booking_vis_payment_handover_gate.sql` must not be replayed against the current aeb8/79c function definitions. The five December runtime permission prerequisites and four verified-refund migrations are already effective in PROD; do not blindly apply every file or run a generic schema push.

The payment-linker patch accepts the exact audited predecessor aeb8 and produces79c, preserving verified-PIN behavior. DEV already has the exact registered79c result. Confirm actual current catalogs and migration records before applying.

PR911's strict comparator and registered DEV contract remain unchanged. PROD's separate historical baseline difference for x904_stage_new_nonmember_candidate is explained by immutable PR907 source and execution history, but it is still a strict-baseline mismatch. Do not report that historical comparator as PASS or change it merely to obtain green.

## Incident and storage boundary

SC1851 correction is a separately guarded, audited one-off SQL transaction, not an automatic deployment migration. It restores confirmed status only after exact receipt923/outbox126515/journal19666/history3905 evidence, checks canonical mirror behavior and preserves all other source/financial fields. It creates no PIN, attendance, custody or device evidence. See the dedicated QA note and SQL. At preparation time it has not been applied to hosted databases.

New invoice PDFs use UUID filenames and authorized PDF reads can render with customer notification disabled. Existing predictable objects require the separate reviewed migration. PROD metadata showed23 objects:4 recognized root legacy invoice filenames and19 nested CST/ERA namespace PDFs. The latter have no proved current reference mapping and remain strict inventory blockers. Do not revoke or label them closed without attribution. Native storage object deletion is required; deleting metadata alone is not revocation.

Anonymous bucket listing returned an empty array (HTTP200) on10Dec01:52WIB despite23 known objects. No storage policy was changed. This is evidence that filenames were not listed anonymously at that snapshot, not proof that old known URLs are inaccessible.

## Physical acceptance remains separate

For each of the six paths, production acceptance needs a coherent booking → confirmed money/journal → correct identity/grant → activation and actual readback → physical scan/check-in → expiry/suspension readback → witnessed VIS return where applicable. Record the exact application, SQL and executor versions and distinguish administrative closure from actual use.

This candidate fixes software defects that can be addressed now. Its software test results do not fabricate six physical transaction acceptances or certify historical card custody.
