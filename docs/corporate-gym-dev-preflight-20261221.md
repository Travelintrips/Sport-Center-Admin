# Corporate GYM – CST-DEV read-only preflight (2026-12-21)
Scope: candidate PR #959 only. No migration applied, no live data altered, no worker enabled and no X904 command sent. PR #956 remains independent.

## Observed CST-DEV metadata
- PostgreSQL 17.6 healthy. Canonical public accounting and sport_center invoice/X904 tables exist; no corporate_gym tables are installed.
- Company 1 AR 1-1030-CST, revenue 4-1017-CST and output VAT 2-1020-CST are active/postable. Sales journal SAL-CST and bank journal BNK-CST active. Six active bank accounts have valid postable COA.
- Public accounting_entry_source includes sport_center_invoice and bank_reconciliation. Company invoice statuses are text; public bank_mutations.bank_account_id and transaction_date, and bank_reconciliation_matches.candidate_id, are text in actual schema. Fixtures updated to match.
- Reviewed role sport_center_app: lacks SELECT/INSERT/UPDATE on public accounting_entries, accounting_entry_lines, bank_mutations, bank_mutation_imports, bank_reconciliation_matches and fleet_ledger_entries. Existing refund policies do not grant the necessary table privileges. Do not grant wholesale access. A narrowly scoped server-side finance adapter and DEV acceptance are required before deployment.
- Existing public GL/period/immutability/ledger projection triggers still need an actual transaction-compatible isolated schema reproduction. No real journal was posted.
- 27 company-1 google_sheet IN unmatched bank rows; none has both canonical_key and import_row_id. No qualifying bank_import canonical receipt observed. Use existing ingestion/provenance adapter, not fabricated data or legacy bypass.
- PPh receivable accounts 1-1074-CST (22), 1-1075-CST (23), 1-1076-CST (25) active/postable; do not infer statutory tax type from rate. vendor_withholding_records is a vendor/payables registry, not customer withholding evidence. Existing corporate-docs, doc-templates, invoice-pdfs and payment-proofs buckets are public; do not store tax certificates there.
- X904: no corporate commands; no CREATE_USER/ACTIVATE_USER/SUSPEND_USER records for the serial in CST-DEV. Latest access snapshot 2026-12-09 15:59:34 UTC, not fresh. Existing observer service is active, not a physical ACK. Corporate disabled-to-enabled proof absent.
- Actual generic claim RPC selected queued/attempts=0 without corporate entitlement recheck. Scoped claim overload accepts UPDATE_USER/DELETE_USER. Candidate adds claim-time check and trigger, skips stale candidates, preserves generic noncorporate auth/lease. Stale corporate command stays queued for explicit cancellation/replan; does not run. Corporate new CREATE_USER is held until physical validation. Disabled account cannot activate from SetUserGroup alone.
- Existing automatic worker calls the corporate cycle only when both its existing global opt-in and exact disposable corporate QA gate are satisfied; no runtime flags changed.
- Partial payment allocation is per unique imported mutation. Debit bank, credit existing AR; cumulative immutable allocation controls partial_paid vs paid. Partial PPh invoice payments reduce gross exposure by reconciled cash; final cash remains blocked until customer tax proof and separate AR allocation are implemented. No real tax certificate received or validated.

## Release gates
1. Isolated candidate CI, exact HEAD; no actual DB mutation.
2. Resolve app-role finance/public RLS through least-privilege existing integration; prove canonical bank import receipt and actual GL projection against DEV-compatible schema.
3. Add private customer withholding document workflow and explicit tax code/COA (not vendor records/public bucket); verified proof must fund the withheld AR portion separately.
4. Physical deny-first CREATE_USER and disabled-to-enabled plus group evidence using approved existing device path and fresh snapshot; never infer enabled from group alone.
5. Controlled queued command cancellation/replan and claim/execution-time eligibility validation in existing worker; no global worker activation or PROD change until release authorization.
