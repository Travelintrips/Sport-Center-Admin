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
