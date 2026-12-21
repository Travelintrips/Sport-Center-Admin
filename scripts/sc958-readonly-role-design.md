# SC958 CST-DEV dedicated read-only database role — review design only

Status: **HOLD / DESIGN ONLY**. Operator approved design, read-only audit, review and rollback planning, not applying grants, changing any database, deploying, merging main, or changing invoices. This file is not a migration and must not be executed by deployment automation. Existing shared DEV configuration remains untouched.

## 1. Audited baseline (21 December 2026)

- Supabase project `xssrfshdrtdfupgqwfdw` returned `CST-DEV / ACTIVE_HEALTHY`. Audit used catalog SELECT and boolean EXISTS only, no customer records exported.
- Existing `sc_booking_dev_737` and `sc_booking_dev_writer` have effective table/column write privileges on 57 application relations (broader audit than the 42 table-level results from the VPS). Session transaction read-only is not an immutable permission boundary.
- No existing login with booking SELECT and zero effective table/column writes was found in the scoped catalog query. Proposed name `sc_booking_dev_readonly_958` was absent.
- RLS is enabled on the inspected booking, payment, membership payment, facility, user, company invoice, bank and settlement tables. Their existing read policies are role-specific, largely `sport_center_app`; a new independent role cannot assume those policies apply. No membership in that existing app role is proposed.
- PUBLIC ACL audit: no PUBLIC direct table/column write grants or PUBLIC EXECUTE of security-definer functions found in the inspected `sport_center`, `public`, `auth`, `storage` schemas. PUBLIC has USAGE but no CREATE in `public`; no PUBLIC USAGE/CREATE in the other three. This is a baseline, not proof of all effective privileges of a role that does not yet exist. Recheck accessible namespaces, routines, functions, sequences, ownership, role membership and default/public grants after provisioning and before login activation. Do not revoke PUBLIC or other existing roles to resolve a failed check without separate authorization.
- Existing synthetic fixture predicates all matched: booking 161 / SC-0278, E2E-DEV marker, noncompany/nongroup, membership 644/payment 3, canonical payment 20. No fixture date or row modified. These IDs are CST-DEV only; never treat matching IDs alone as proof of identity in another project.
- Application evidence at `9a5e9bbf66fa22d963f77792b657521986691683`: eight CI workflows passed, including isolated HTTP gate and actual disposable PostgreSQL read-only transaction checks. They do not establish least privilege of a live DB login.

## 2. Scope: first pilot only, not the full admin website

Use a dedicated fixture-only backend on loopback 3240. No shared role, direct production access, device/WA/email writes, login/logout writes, company invoice reads or writes, bank/settlement changes, or administrative workers. Do not repoint shared website until the separately approved activation gate is satisfied. Keep the prior service and frontend intact.

Only the non-company, non-group synthetic SC-0278 fixture, its exact linked canonical and membership receipt and facility may be read. Select only the minimum fields needed to show booking ID/order, booking date/time, status, amount, facility and effective confirmed payment date. Exclude all other bookings, contact data, payment proof, bank accounts, password hashes, session/OTP credentials, invoice records and settlement metadata from the new role. The isolated QA-SC-1854 and QA-SC-1819 test orders are not real shared DEV or production rows.

A dedicated, existing, operator-designated synthetic DEV admin account ID is required and not yet provided. Do not invent or create an account, reuse a production identity, bypass auth, issue a test token for a real identity, or grant access to all users. Current admin role/account status must still be checked for every authenticated request.

## 3. Proposed database permission matrix (not applied)

| Object | Proposed column-level SELECT only | Row constraint (new role only) |
| --- | --- | --- |
| sport_center.sport_bookings | id, order_number, customer_name (synthetic marker), facility_id, booking_date, start_time, end_time, total_price, grand_total, status, source, membership_id, membership_payment_id, company_invoice_id, company_customer_id, group_ref | exact SC-0278 synthetic predicate below |
| sport_center.sport_payments | id, booking_id, source_membership_payment_id, amount, status, payment_method, paid_at, confirmed_at | id=20, booking_id=161, source_membership_payment_id=3, confirmed, and visible exact booking |
| sport_center.sport_membership_payments | id, membership_id, amount, status, payment_method, payment_date, confirmed_at | id=3, membership_id=644, confirmed, and visible exact booking |
| sport_center.sport_facilities | id, name, category | facility linked to visible exact booking |
| sport_center.users | id, role, account_status, optionally name/email only after UI projection review | one explicitly approved synthetic admin ID; if no approved ID, no policy/LOGIN |
| company_invoices, company_invoice_items, bank_mutations, settlement, other relations, sequences, write-capable routines | none | none |

No blanket schema/table SELECT, no default privileges, no schema CREATE, no role membership, no ownership, no INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER rights or sequence USAGE/UPDATE, no grant option. No new SECURITY DEFINER, public grants, role changes for existing services, disabled RLS or credential in Git.

Proposed role attributes (illustrative, DO NOT RUN):
```sql
CREATE ROLE sc_booking_dev_readonly_958
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1;
ALTER ROLE sc_booking_dev_readonly_958
  SET default_transaction_read_only = on;
ALTER ROLE sc_booking_dev_readonly_958
  SET statement_timeout = '15s';
-- Schema USAGE and column grants only after separately approved provisioning:
-- GRANT USAGE ON SCHEMA sport_center TO sc_booking_dev_readonly_958;
```

RLS policy names to reserve (none created): `sc958_ro_booking`, `sc958_ro_payment`, `sc958_ro_membership_payment`, `sc958_ro_facility`, `sc958_ro_admin_identity`. Each must be `FOR SELECT TO sc_booking_dev_readonly_958`, restricted as above; no INSERT/UPDATE/DELETE/ALL policy. Example booking predicate, to be copied into a reviewed future migration only:
```sql
id = 161 AND order_number = 'SC-0278'
AND customer_name LIKE 'E2E-DEV-%'
AND source = 'gym_membership_payment'
AND membership_id = 644 AND membership_payment_id = 3
AND company_invoice_id IS NULL AND company_customer_id IS NULL
AND group_ref IS NULL AND status = 'confirmed'
```
Dependent policies must use exact IDs and EXISTS against this booking as visible to the role; facility must use the linked facility only. They must not widen the scope through a definer function. Record the exact canonical role/ACL/policy fingerprint before change and after planned provisioning. The role remains NOLOGIN until all checks are reviewed. A password or other dedicated authentication method is only provisioned via approved secret storage at a later explicit activation; no reuse of existing secrets.

## 4. Source review blockers (no source modifications included)

1. Current `GET /api/bookings` in bookings.ts uses all-column reads, paid-date SQL containing unconditional references to company_invoices and company_invoice_items, and enriches via group, bank, membership and combined receipt lookups. Column-level grants above intentionally cannot run that generic implementation. **Do not fix it by granting invoice or broad read access.** Design a separate opt-in fixture-only projection inside the candidate read-only path that omits company/group/invoice/settlement and unrelated enrichment, with explicit projections and Jakarta date canonical-mirror precedence. Leave ordinary booking queries and invoice code untouched. Restrict detail to the exact authorized fixture; no generic customer-access bypass.
2. `authMiddleware` selects role/account status from users, while `GET /api/auth/me` currently selects the entire row and computes hasPassword from passwordHash. The role must never be granted password_hash. Review a separate candidate-only minimized identity projection for the authorized preview account; do not fabricate hasPassword or weaken the role/status verification. New login remains blocked; validate an existing approved DEV session or design a separate secure preview authentication flow subject to review.
3. Recheck `GET /api/facilities` (all-column facilities/image reads) and `/api/bookings/groups` against the proposed minimal allowlist; narrow them or disable them for the fixture pilot. Frontend may show incomplete admin functionality until dedicated preview projections are adapted/tested. Do not grant extra tables solely to remove UI errors.
4. Actual startup verify-only routine reads system catalogs and takes an advisory transaction lock; validate startup with the new restricted login in isolated QA. No permission to execute payment-writing functions, alter definitions, apply backfill, or run migrations. Validate actual candidate pool preserves read-only settings on reconnect. Assess external/side effects of allowed GET handlers and reject if not pure.
5. Independently review source, exact grants/policy predicates, all reachable routines and schema privileges, existing auth, ingress, frontend compatibility, and concurrency. A reviewer other than the author must approve the exact eventual implementation. The PR is still draft.

## 5. Future execution gates (explicit approval separately required)

- First prepare and test the narrow projection and actual auth on a disposable DB with synthetic fixtures, actual candidate pool and a restricted role wearing the proposed ACL. Exercise authorized reads, denied unrelated rows, wrong/expired/demoted identities, no password_hash access, HTTP mutation rejection, no company invoice access, RLS enabled. Prove direct DML denied with SQLSTATE 42501 even in a deliberately read-write transaction in **disposable CI only**; the earlier 25006 test alone demonstrates session read-only, not ACL safety. Verify no write-capable routines, schema CREATE, grant options, role membership, ownership or unsafe inherited column/table rights. Test reconnect; cleanup only disposable DB.
- Before any later CST-DEV change, confirm exact project xssrfshdrtdfupgqwfdw via Supabase metadata and exact host/pooler username, verified TLS, exact reviewed commit, role absent, exact policy names absent, fixture/identity still valid, existing grants/RLS fingerprints, secure stored backup of definitions/ACL/role memberships and rollback authorization. Do not print secrets or read production. No SQL executes in current stage.
- A future separately approved operation would create the NOLOGIN role, grant just the audited column SELECT and create only its SELECT policies in one transaction. Use catalog checks under the actual proposed role to confirm effective permissions before enabling login; no live test DML (even rollback-only) on business tables. Any unexpected inherited rights or missing policy causes HOLD and abort. Enable login only after independent review, authentication, protected ingress, and secrets storage approvals.
- Only then consider separately authorized loopback candidate service with read-only launcher, no shared service restart before verified health/readiness and authenticated GET tests; no production auto-deployment, main merge, or company invoice changes.

## 6. Rollback design (not executed)

Before provisioning save role-absence proof, exact existing ACL/RLS/policy/role membership fingerprints and approved source/backup. After each future action keep the exact new role and policy definition manifest. If a failure occurs after provisioning:

1. Do not switch website routing; if subsequently activated, restore only prior verified DEV ingress/frontend and stop the new candidate service, leaving existing services alone.
2. Disable login for only the new role, terminate only sessions authenticated as that role if explicitly authorized, remove the dedicated credential from approved secret storage; never rotate shared passwords.
3. In one approved transaction verify the actual new policy definitions and role grants match the manifest, drop only five named candidate policies on their exact tables if created, revoke only the candidate's explicitly granted column SELECT and schema USAGE, and check role dependencies/ownership/membership. Abort on unexpected dependencies. Drop only the new role when dependency-free. No DROP OWNED, CASCADE, global revoke, disabling RLS, or modifying the old app role.
4. Read back exact pre-change ACL/policy/role fingerprint, ensure candidate role/policies absent, existing RLS preserved, old DEV health/revisions unchanged and no new data writes. Production must not be accessed or changed.

## 7. Current outcome

Catalog audit and review design complete. Role has not been created. No live grants/RLS/SQL writes, credentials, services, Nginx, invoice data/code, main branch or production changes. Remaining: designated synthetic admin identity, approved source-only projection work, independent review, isolated actual least-privilege test and separate approval for any CST-DEV provisioning. Do not describe this design as an operational read-only website deployment.
