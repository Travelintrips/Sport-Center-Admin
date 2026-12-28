-- Diagnostic only. Run through the actual DEV application connection, not an admin substitute.
-- No grants, role changes, business data reads or writes.
BEGIN READ ONLY;
SELECT current_user AS effective_role, session_user AS login_role,
       current_setting('row_security') AS row_security,
       r.rolsuper, r.rolbypassrls
FROM pg_roles r WHERE r.rolname=current_user;
WITH required(rel,col) AS (VALUES
 ('payment_settlement_items','payment_id'),
 ('payment_settlement_items','item_status'),
 ('payment_settlement_items','settlement_id'),
 ('payment_settlement_batches','id'),
 ('payment_settlement_batches','status'),
 ('payment_settlement_batches','bank_mutation_id'),
 ('payment_settlement_batches','canonical_bank_mutation_id'),
 ('company_invoice_items','booking_id'),
 ('company_invoice_items','invoice_id')
)
SELECT rel,col,
 CASE WHEN a.attnum IS NULL THEN false ELSE has_column_privilege(current_user,c.oid,a.attnum,'SELECT') END AS can_read,
 c.relrowsecurity AS rls_enabled,
 CASE WHEN c.oid IS NULL THEN NULL ELSE row_security_active(c.oid) END AS rls_active,
 (SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid AND p.polcmd IN ('r','*')
 AND EXISTS (SELECT 1 FROM unnest(p.polroles) x(role_oid)
 WHERE CASE WHEN x.role_oid=0 THEN true ELSE pg_has_role(current_user,x.role_oid,'USAGE') END)) AS applicable_read_policies
FROM required q
LEFT JOIN pg_namespace n ON n.nspname='sport_center'
LEFT JOIN pg_class c ON c.relnamespace=n.oid AND c.relname=q.rel
LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname=q.col AND a.attnum>0 AND NOT a.attisdropped
ORDER BY rel,col;
ROLLBACK;
-- A missing grant or applicable policy is a blocker. Presence alone is not proof
-- of complete settlement visibility: independently verify policy predicates,
-- ownership, authorization scope, concurrency and actual HTTP fixture tests.
-- Never use this diagnostic as release authorization.
