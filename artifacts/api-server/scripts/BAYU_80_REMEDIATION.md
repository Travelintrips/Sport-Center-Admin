# Bayu member 80 historical correction - NOT YET APPROVED FOR PROD

Evidence: payment 36 (3 Aug to 3 Sep), payment 46 (8 Sep to 8 Oct), payment 51 reuses QRIS receipt of 46 (609086145850), payment 75 is a distinct 5 Oct transaction (610057641525), and Bayu's 2 Nov receipt has QRIS number 611021030026. Merchant QRIS candidate 16 (630648744192) has an 11-second timestamp difference and remains unmatched.

Corrective order after independent bank matching: preserve original records, lock membership 80 and related payments, reverse the duplicate journal 1128 by independent compensating entries without editing the original, invalidate duplicate membership entitlement 51 and its mirrored canonical payment without refunding non-existent cash, reallocate payment 75 to 9 Oct through 9 Nov, and create a single historical booking for the 2 Nov receipt covering 10 Nov through 10 Dec. Never create another bank credit or re-confirm an existing receipt. Run checks of BizPortal journals, output VAT, check-ins and X904 entitlement before and after. Keep any dates 4-7 Sep as unpaid gap, not automatically covered.

The ordinary renewal endpoint does not support safe historical allocation. Do not use it. A dedicated correction route and real PostgreSQL integration tests are prerequisites. Keep PROD unchanged until cross-reference of payer and merchant QRIS, review, and owner release controls pass.

## Actual canonical trigger constraints (read-only PROD inspection, 14 Dec)
`sport_center.sync_membership_payment_to_canonical()` is AFTER INSERT/UPDATE confirmed and requires exactly one existing booking linked to the membership payment, a unique Owner-approved facility/company mapping, and a unique active settlement configuration. The trigger sets canonical `paid_at` from `confirmed_at` (not `payment_date`) and creates/updates a confirmed `sport_payments` record that can generate accounting entries. A naive backdated insert can therefore post a new duplicate financial receipt or fail due to missing booking; a safe one-time administrative correction must establish the historical booking first under row locks, bind the existing merchant QRIS exactly once, and verify the journal/outbox/public projection before commit. Ordinary `finalizeAdminGymPayment()` also pushes bank mutations and queues X904 entitlement events and must not be reused blindly for historical correction.

## Proof object integrity snapshot (retrieved from the stored public bucket, 14 Dec 2026)

| Payment | SHA-256 of uploaded image bytes |
|---|---|
| #36 | `d1ba94a57c1a26fb26a2e35501871820451d0499644ef93e029bf8280910d46d` |
| #46 | `b24b6b48be69e2cdc1a8b0611ddb22f7f7e909417ebdd6fb72c5047ed9cb2169` |
| #51 | `c7c5f2dbd52fa7e8744372acd2705e6459e3ebeb9d3c738501734253052625b1` |
| #75 | `6d225a5d82d3289ffa84ba4247cd0a4c31b40426a72019e760962ef1087af69e` |

The #46 and #51 *image files differ*, but visual inspection established the same underlying QRIS payment reference `609086145850`; SHA differences alone are not evidence of independent payments. Re-fetch and compare these image checksums immediately before any historical amendment, and require a human reviewer to verify the reference in the saved image. These are evidence integrity anchors, not merchant settlement confirmation.

## Disposable atomic PostgreSQL 17 E2E

CI runs `bash artifacts/api-server/scripts/run-bayu-atomic-pg17-e2e.sh` against a fresh PostgreSQL 17 disposable container. The SQL fixture verifies a rejected bank-reference check rolls back all partial changes; and, on a simulated independently verified receipt, the adjustment has exactly one reversal, no duplicate bank receipt, and no overlapping confirmed periods. Replay of reversal or bank claim is rejected by unique constraints. This is an **isolated data model**, not a real app HTTP/database integration test or authorization for posting to PROD.

The two connected Gmail accounts were checked for merchant QRIS notifications between 1–4 Nov 2026; neither returned matching email. The database's sanitized merchant-email event #16 is still unmatched with no issuer/acquirer correlation ID. To permit a real historical booking after remapping #75, obtain independent merchant confirmation matching issuer QRIS `611021030026` to merchant QRIS `630648744192`, or a signed Owner/Finance manual reconciliation receipt backed by acquirer statement. Keep automated cash posting and X904 changes OFF until review gates pass.

## Critical new production finding — shared public accounting journal

Read-only PROD snapshot confirms:
- Public sport payment SCPAY-SC-530 id 202035 is posted, linked to accounting payment 11619 and entry 33443.
- Duplicate SCPAY-SC-540 id 205515 is also posted, linked to accounting payment 11628 and entry 33462.
- Both entries 33443 (valid #46) and 33462 (duplicate #51) belong to public journal 8194. Never reverse or void whole journal 8194; a compensating adjustment must target entry 33462 and preserve 33443.
- Duplicate entry 33462: debit clearing account 75590 Rp300000, credit revenue 72354 Rp270270 and credit output VAT 49109 Rp29730. The public ledger uses whole rupiah while Sport Center journal #1128 uses Rp270270.27 and Rp29729.73. Reverse exact, independent ledger balances.
- Accounting payment 11628 remains posted with void_entry_id null; entry 33462 is not voided or reversed.
- The source mirror trigger prevents status changes on a posted public payment outside the separate accounting reversal flow. Do not simply change #51/#540 to cancelled/rejected first.
- Preflight now validates these identifiers and posts a fail-closed public-ledger blocker. Review fingerprint v3 includes the public ledger count and rounding. Actual HTTP plus PostgreSQL 17 disposable tests cover public VAT drift and preservation of valid entry 33443.

## Post-review security fixes (source-only)
- The actual HTTP + PostgreSQL 17 test now creates fixtures in one transaction, explicitly tracks successful fixture ownership, and never removes pre-existing objects after setup refusal.
- A second disposable PostgreSQL 17 runner deliberately seeds a pre-existing sentinel, runs the guarded test expecting refusal and verifies that the sentinel still exists afterwards. No production database or shared DEV database is involved.
- The real PostgreSQL suite is excluded from both generic Jest commands; it is executed only by its dedicated CI runner, with a fixed loopback DSN, dedicated DB name and enforced host/port checks.
- Evidence fingerprint v4 includes actual posted public-accounting payment and entry values (IDs, statuses, amounts, links, reversal/void flags), not merely success/failure row-count predicates. Regression tests compare two distinct invalid amounts and statuses, ensuring they produce different review hashes.
- Real HTTP + PostgreSQL 17 still exercises only source/read-only preflight and synthesized financial fixture, not the actual finance executor or real PROD accounting triggers. Financial PROD remains NO_GO until cross-reference, approved real correction and signed release controls are available.

## Dedicated correction release authorization contract
The new source-only module bayu-release-authorization.mjs binds PR SHA, 64-digit evidence digest, signed independent review receipt metadata, a separate Owner email OTP purpose and single-use state, and an independently sourced Mandiri issuer-to-acquirer statement for 2 November. It is **deliberately non-executable and always returns NO_GO** because these source-side fields are not an independently signed receipt or verified bank settlement by themselves. It does not issue/consume an OTP or write a ledger row.
An executor must query and cryptographically verify immutable reviewer and merchant evidence, consume the OTP once under row locks, implement dual-ledger compensating entries and status reconciliation atomically, and prove real PostgreSQL outbox + BizPortal + tax + X904 E2E before PROD can ever be authorized.

## Isolated two-ledger compensating transaction contract
The new bayu-dual-ledger-pg17-contract.sql runs in the same disposable PostgreSQL 17 CI container. It models the exact posted original Sport Center journal 1128 and public accounting entries 33443/33462 under shared public journal 8194.
It tests five conditions: automatic rollback of both ledger changes when merchant evidence is missing; unchanged source journals after rejection; balanced *independently rounded* Sport Center and public entry reversals; preservation of valid #46 public entry 33443; and rejection of duplicate/replayed reversal.
The public compensating entry debits revenue 270270 and VAT 29730 and credits clearing 300000, whereas Sport Center reverses 270270.27 and 29729.73; no reversal should target entire journal 8194.
**Important limitation:** the fixture is a disposable schema model, not a live app executor or actual posting against existing public accounting entries. No PROD/DEV shared write path exists yet and no financial approval has been granted.

## OpenClaw dual-ledger test-model review resolution
Reviewer observed that balance-only tests could accept incorrectly distributed revenue/tax despite totals balancing; expanded the fixture to assert exact multiset account/side/amount tuples of original and compensating Sport Center journal as well as original, valid #46 and reversed public/BizPortal entry lines. Additional tests independently reject replay at Sport Center journal and public entry level, and verify that a multi-table replay attempted before a public uniqueness failure rolls back membership changes without disturbing accounting links. CI now mandates nine distinct dual-ledger markers, plus the five original disposable PG17 controls. These remain isolated tests, **not a real correction executor or approval to mutate PROD**.

## Executable QA prototype

The source module bayu-dual-ledger-executor.mjs performs real PostgreSQL transactions using BEGIN, advisory locks and row locks, source verification, compensating journal and entry inserts, member period adjustment, November bank-claim allocation, receipt consumption, and COMMIT/ROLLBACK. The run-bayu-dual-ledger-executor-realpg.sh test exercises a real Node/pg client against disposable PostgreSQL17 on loopback. The dedicated realpg.mjs suite verifies missing/wrong evidence rejects without mutations, a valid synthetic QA receipt permits a single atomic correction, original entries remain and replay is denied.

Isolation is deliberate: it only runs under NODE_ENV=test against database bayu_exec_ci containing schema bayu_dual_qa. There is no live DEV/PROD invocation. The verified_qa receipt is synthetic, NOT an independently verified Mandiri bank statement, reviewer receipt, or real Owner OTP. Actual Sport Center/BizPortal tables and triggers, public booking projections and X904 have not yet been exercised by this prototype. Do not promote by changing environment flags alone.

## Executable QA continuation — transaction failure, concurrency and actual-name ledger stage

- The prototype now forces a real database exception on the last receipt update, after all ledger and period mutations; full snapshots of all eight QA tables must remain identical. Concurrent calls using the same receipt permit exactly one commit, and even another valid synthetic receipt cannot replay the already corrected source.
- The separate bayu_schema_ci disposable database reuses the checked-in catalog-derived refund fixture DDL and public accounting guard functions plus the existing Sport Center posted-journal guards, with the actual object names sport_center.accounting_journals, sport_center.accounting_journal_lines, public.accounting_entries, public.accounting_entry_lines and public.fleet_ledger_entries. The runner seeds only synthetic data. Parent booking/payment records are minimal, and this is not a full clone of either environment.
- The stage posts draft headers, reverses exact original lines using database-generated IDs, verifies the downstream ledger projection, posts both headers on the same connection and preserves both original public entries (including valid #46). It does not void the entire shared journal. It fails closed on an accounting-period lock, missing downstream projection (even where the actual projection trigger swallows its error), source immutability or replay. The fixture uses a synthetic open December adjustment date, not approval of the actual accounting date.
- Source review found that the existing general reverseJournalEntry() hardcodes account codes and writes through the global DB, and reversePublicAccountingEntry() uses a separate pool and independent tax writes. Neither is suitable as-is for this case. Reuse the single-transaction and projection-readback pattern, not those helpers.
- This stage is guarded by NODE_ENV=test, fixed disposable DB names and a QA marker. It has no production HTTP entry point, does not consume real Owner OTP, and does not change actual accounting payment void links, canonical payment/booking status, tax records, bank receipts, outbox, public bookings or X904. Full actual-schema membership/payment/booking/mandiri/tax trigger parity, role/RLS validation and cross-reference evidence remain mandatory. No DEV/PROD financial mutation, release or deployment is authorized.

## Owner manual November booking boundary (clarified 14 Dec)
- Historical correction cancels #51 as duplicate, remaps #75 to 9 Oct–9 Nov, preserves payment date 5 Oct and the original proofs, and retains valid #36/#46. The Owner, not the correction executor, will create the separate 2 Nov payment booking for 10 Nov–10 Dec.
- The disposable executor no longer inserts a November membership period or allocates its bank candidate. The preview separates the two corrective operations from the manual-booking instructions; all existing financial release gates remain closed.
- The catalog-derived ledger test now also uses a minimal Drizzle-shaped membership, membership-payment, booking and canonical-payment subset. Both compensating journals plus membership and booking changes occur in one PostgreSQL transaction. A forced final membership write failure rolls all of them back. The successful case preserves original proofs, payment dates, unaffected #36/#46 and other membership records, and creates no November payment or booking. The current membership projection is expired in the synthetic 14 Dec scenario.
- This does NOT prove live canonical/public void transitions, production trigger/RLS parity, tax correction or bank matching. The actual-name test deliberately leaves canonical payments unchanged and returns canonicalVoidPending. No real data mutation or device activation is allowed.
- The ordinary admin renewal start-date validator has a rolling 30-day limit. On 14 Dec, 10 Nov is already 34 days earlier. A separately authorized, tightly scoped historical entry path is required before the Owner can create that booking; do not globally bypass date checks or use the ordinary admin finalize side effects. Retain the independent issuer/acquirer proof requirement, independent review and Owner approval.
