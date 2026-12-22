import type { Pool } from "pg";

/** Fail closed using effective privileges, not merely the configured DSN name. */
export async function assertCorporateOpsRole(pool: Pool): Promise<void> {
  const {rows}=await pool.query(`
    WITH corporate AS (
      SELECT c.oid,c.relname,c.relrowsecurity,c.relforcerowsecurity,c.relowner
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='sport_center' AND c.relname IN
        ('corporate_gym_contract_drafts','corporate_gym_roster_drafts','corporate_gym_draft_audit')
        AND c.relkind='r'
    )
    SELECT current_user='sc_corporate_ops_dev' AND session_user=current_user
      AND NOT (r.rolsuper OR r.rolinherit OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid)
      -- PG17 non-superuser CREATEROLE automatically receives ADMIN only.
      -- Permit only the managed DBA's administrative membership, no SET/INHERIT.
      AND NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles member ON member.oid=m.member
        WHERE m.roleid=r.oid AND NOT (member.rolname='postgres' AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option))
      AND (SELECT count(*)=3 AND bool_and(relrowsecurity AND relforcerowsecurity AND relowner<>r.oid) FROM corporate)
      AND NOT EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%'
          AND c.relkind IN ('r','p','v','m','f') AND c.oid NOT IN (SELECT oid FROM corporate)
          AND CASE WHEN c.relkind IN ('r','p','v','m','f') THEN (has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
            OR has_any_column_privilege(c.oid,'INSERT,UPDATE,REFERENCES')) ELSE false END
      )
      AND NOT EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%'
          AND c.relkind='S' AND NOT (n.nspname='sport_center' AND c.relname IN
            ('corporate_gym_contract_drafts_id_seq','corporate_gym_roster_drafts_id_seq','corporate_gym_draft_audit_id_seq'))
          AND CASE WHEN c.relkind='S' THEN has_sequence_privilege(c.oid,'USAGE,UPDATE') ELSE false END
      )
      AND NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prosecdef AND n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema' AND has_schema_privilege(n.oid,'USAGE') AND has_function_privilege(p.oid,'EXECUTE'))
      AND NOT EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
        WHERE n.nspname IN ('public','sport_center') AND c.relkind IN ('r','p','v','m','f')
          AND c.oid NOT IN (SELECT oid FROM corporate)
          AND NOT (n.nspname='sport_center' AND (
            (c.relname='users' AND a.attname IN ('id','name','company_name','role','account_status','account_type','payment_terms_days')) OR
            (c.relname='sport_memberships' AND a.attname IN ('id','name')) OR
            (c.relname='gym_x904_member_mapping' AND a.attname IN ('membership_id','status','device_serial'))))
          AND has_column_privilege(c.oid,a.attnum,'SELECT')
      )
      AND NOT EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema' AND has_schema_privilege(n.oid,'CREATE'))
      AND NOT EXISTS (SELECT 1 FROM corporate c WHERE
        has_table_privilege(c.oid,'DELETE,TRUNCATE,TRIGGER,REFERENCES')
        OR has_any_column_privilege(c.oid,'REFERENCES'))
      AS safe
    FROM pg_roles r WHERE r.rolname=current_user
  `);
  if(rows.length!==1 || rows[0]?.safe!==true) throw new Error("CORPORATE_OPS_DATABASE_ROLE_UNSAFE");
}
