# Corporate GYM Membership — Phase 1 source-only candidate

## Confirmed requirements
- Corporate rate independent of the regular fee, determined by agreed employee quota.
- One consolidated company invoice, TOP supported; replacing an employee during the agreement retains history and does not increase the seat charge.
- Reuse Sport Center's existing membership identities and verified X904 mappings, not a new device connector.

## Implemented in this draft
- Admin menu /admin/corporate-gym, opt-in DEV-only API.
- Existing company selection, immutable draft contract, configurable per-seat rate, seat cap, dates, TOP and monthly / per-contract cycle.
- Draft roster with NIK, name and optional exact existing GYM member ID; transaction-serialized additions and replacements, persistent audit, old rows retained.
- View read-only existing mapping presence (not machine state/ACK), no PIN or biometric exposure.
- Consolidated pre-tax preview with full roster, period and due date. No invoice number allocation, receipt, AR/GL or bank mutation.
- Server-only new-table RLS / narrow role grants. New migration is a candidate only, not applied to real DEV or PROD.

Decisions to confirm: fixed contracted quota (must be full to preview), full price for a partial calendar month, TOP calendar days from issue date, monthly or per-contract rate. Contract pricing is manual, not automatic tiers. Draft replacement changes the proposed roster only. No real membership record or access rights are created or changed.

## Phase 2 release blockers (must be implemented before activation)
1. Formal company credit approval, limits, immutable contract/term and invoice/roster snapshot; one invoice per billing period and stable idempotency. Reuse the existing global invoice number allocator, company customer, tax treatment and terms; determine proper invoice item representation rather than fake bookings.
2. Existing invoice journal helper is cash/revenue on confirmation; implement verified receivable recognition and settlement/reconciliation without double revenue, bank mutation or fabricated employee payments. Do not mark corporate member paid on credit.
3. X904 worker currently requires confirmed positive payment and exactly one canonical booking. For approved TOP introduce distinct corporate entitlement evidence, independent of payment. Preserve regular membership and all existing X904 safety gates. Never synthesize membership payment or booking to bypass the guard. Check policy across manual activation, scheduled expiry, stale commands, trusted attendance, and reconciliation.
4. On replacement, existing employee suspend must be independently ACK/read-back confirmed before enabling new employee; preserve unrelated valid regular entitlements, unique verified identity and capacity. Implement authoritative roster effective dates / pending lifecycle, idempotency, audit, expired and overdue policy. Existing worker/dispatcher configuration stays untouched.
5. Specify overdue grace and contract termination behavior with Owner; do not implicitly reuse regular +7 day grace.
6. Real HTTP/PostgreSQL test and full build CI, then isolated DEV smoke/review, then separately approved activation. No production or physical device action.

## Scope
This is functional draft CRUD/preview, not a deployed or financially/physically operational Corporate Membership implementation. No real membership/financial/door action is authorized by it.

## Phase 2 candidate — explicit credit authorization and immutable Finance handoff
- Owner or Super Admin must choose grace days (0–30) and full-period vs daily proration, then confirm the exact roster/contract revision. Draft editing is disallowed after approval. This is commercial credit approval ONLY, not a release/OTP or authorization to activate a device.
- Existing active company must allow monthly billing, have TOP terms at least the contract TOP and positive monthly credit limit. For this draft, use the lower of the approved/current company limit as a conservative ceiling across outstanding company invoices and unresolved corporate-GYM finance requests. Existing booking invoice writers do not share the new credit lock, so the canonical issue transaction MUST revalidate cross-module exposure before actual invoice issuance.
- Immutable unique request per contract billing period reserves a reviewed gross ceiling, at least the proposed pre-tax subtotal. Same request is idempotently reused; changed value rejected. Requested issue date is server WIB date; due date is only a proposal, final document must use actual issue date. No invoice number, AR/GL or bank mutation is posted.
- Replacement on approved contract is a pending access-review request. Old roster and current entitlement are unchanged; duplicate request blocked. Neither this module nor the credit policy calls worker, ADMS or device; use the existing verified mapping scoped to X904. Subsequent source integration must enforce exact identity, revocation/ACK/read-back, preserve other valid entitlements and prevent concurrent activation.
- Pure entitlement function is a policy contract, not wired to a live device or trusted invoice evidence. It fails closed on absent posted AR, invoice issuance, mapping, settlement proof, dates, replaced/voided rows and expiry. A balanced issue/settlement journal proposal distinguishes AR recognition (no bank) from settlement (no second revenue). Account purposes are not COA IDs. Finance must validate gross, tax treatment, evidence of withholding and canonical ledger/account IDs before posting.
- Existing generic company invoice code aggregates unpaid invoices with booking items and posts cash+revenue on manual paid status; it cannot be reused unmodified for corporate GYM AR. Next implementation must protect corporate GYM invoices from legacy append/rebuild/payment paths, integrate canonical AR/GL/bank reconciliation and establish trusted invoice/AR evidence. Actual active release needs Owner gate/OTP and independent device read-back acceptance.
- New approval/request records are insert/read only in the DEV candidate; no release, void, cancel or settlement mutations are exposed yet. Pending reservation remains held until future authorized finance lifecycle resolves it. This avoids pretending approval or request equals invoice issuance.


## Phase 3 — Canonical invoice and AR/GL (isolated acceptance only)

- Owner/Super Admin reviews an exact request, tax configuration and snapshot, and explicitly issues; same request/review is idempotent. A stale review or closed CST financial period fails closed.
- Issue uses the existing permanent monthly invoice number registry, a real consolidated service invoice line (no fake booking), immutable roster snapshot, TOP calculated from the actual issue date, and canonical CST sales journal SAL-CST / AR 1-1030-CST / revenue 4-1017-CST / output VAT 2-1020-CST. No revenue recognition before contracted service starts. The pre-tax rate is the agreed membership rate; when the configured effective Sport Center PPN is 11%, VAT is additive and DPP Nilai Lain is presented at 11/12 of the agreed amount. Any other effective configuration requires review. PPh follows the existing company configuration. AR is gross until official settlement; net payable separately reflects withholding.
- Single transaction inserts the invoice, local journal, public AR entry, verifies projected fleet ledger lines, tax records and permanent binding/receipt. Closed period or absent/mismatched GL rolls everything back. Bound invoices are excluded from the generic booking invoice aggregation and protected from legacy mutation or booking links. No cash, bank mutation, member payment, X904 command, or entitlement activation is generated.
- The disposable fixture models the applicable canonical fields, grants, RLS and projection behavior; it is NOT proof of production database migration compatibility. Actual DEV schema/grants, COA, period, projection and invoice rendering/roster appendix require separate evidence before deployment. Bank reconciliation, PPh evidence, settlement, reversal/void, OTP governance and X904 ACK-based employee activation/replacement remain gated. No active database or device is touched.
