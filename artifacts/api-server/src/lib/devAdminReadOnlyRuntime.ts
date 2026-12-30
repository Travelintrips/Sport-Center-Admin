import type { Pool, PoolClient } from "pg";

// The dedicated runner must receive a curated environment, not a copy of the
// normal API service or its cloud credentials. Only the direct CST-DEV host is
// supported; no general PostgreSQL URL or pooler routing override is accepted.
const DEV_HOST = "db.xssrfshdrtdfupgqwfdw.supabase.co";
const ENV_ALLOWED = new Set([
  "PATH", "HOME", "LANG", "LC_ALL", "TZ", "NODE_ENV", "APP_ENV", "SESSION_SECRET",
  "SC_DEV_ADMIN_INGRESS_ONLY", "SC_DEV_ADMIN_INGRESS_IDS",
  "SC_DEV_ADMIN_INGRESS_SESSION_SECRET", "SC_DEV_ADMIN_INGRESS_GOOGLE_CLIENT_ID",
  "SC_DEV_ADMIN_INGRESS_PORT", "SC_DEV_ADMIN_INGRESS_PROXY_SECRET",
  "SC_DEV_ADMIN_INGRESS_GOOGLE_SUBJECTS", "SUPABASE_DATABASE_URL_DEV",
]);
export function assertReadOnlyRuntimeEnvironment(env: NodeJS.ProcessEnv): number {
  if (env.NODE_ENV !== "development" || env.APP_ENV !== "development" ||
      env.SC_DEV_ADMIN_INGRESS_ONLY !== "true" ||
      Object.keys(env).some(key => !ENV_ALLOWED.has(key))) {
    throw Error("DEV_ADMIN_RUNTIME_ENV_DENIED");
  }
  let url: URL;
  try { url = new URL(env.SUPABASE_DATABASE_URL_DEV ?? ""); }
  catch { throw Error("DEV_ADMIN_DATABASE_TARGET_DENIED"); }
  if (url.protocol !== "postgresql:" || url.hostname !== DEV_HOST ||
      (url.port && url.port !== "5432") || url.pathname !== "/postgres" ||
      !url.username || !url.password || url.search || url.hash ||
      !/^[a-z][a-z0-9_]{1,62}$/.test(url.username) || url.username === "postgres") {
    throw Error("DEV_ADMIN_DATABASE_TARGET_DENIED");
  }
  const raw = env.SC_DEV_ADMIN_INGRESS_PORT ?? "";
  const port = Number(raw);
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(port) || port < 1024 || port > 65535)
    throw Error("DEV_ADMIN_PORT_DENIED");
  return port;
}

// Role privilege checks are deliberately conservative. No service role,
// inherited role, ownership, writable relation/column/sequence, schema CREATE,
// or executable non-system SECURITY DEFINER routine is accepted.
export async function assertReadOnlyDatabaseClient(client: Pick<PoolClient, "query">): Promise<void> {
  const { rows } = await client.query<{safe: boolean}>(`
    SELECT (
      current_setting('transaction_read_only') = 'on'
      AND current_setting('default_transaction_read_only') = 'on'
      AND current_user = session_user
      AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.member=r.oid)
      AND NOT has_database_privilege(current_user,current_database(),'CREATE')
      AND NOT EXISTS (
        SELECT FROM pg_namespace n WHERE n.nspname NOT IN ('pg_catalog','information_schema')
        AND left(n.nspname,3) <> 'pg_'
        AND (n.nspowner=r.oid OR has_schema_privilege(n.oid,'CREATE'))
      )
      AND NOT EXISTS (
        SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND left(n.nspname,3) <> 'pg_'
        AND (c.relowner=r.oid OR CASE
          WHEN c.relkind IN ('r','p','v','m','f') THEN
            has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR has_any_column_privilege(c.oid,'INSERT,UPDATE,REFERENCES')
          WHEN c.relkind='S' THEN has_sequence_privilege(c.oid,'USAGE,UPDATE')
          ELSE false END)
      )
      AND NOT EXISTS (
        SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND left(n.nspname,3) <> 'pg_'
        AND (p.proowner=r.oid OR
          (p.prosecdef AND has_schema_privilege(n.oid,'USAGE') AND has_function_privilege(p.oid,'EXECUTE')))
      )
    ) AS safe FROM pg_roles r WHERE r.rolname=current_user
  `);
  if (rows.length !== 1 || rows[0].safe !== true)
    throw Error("DEV_ADMIN_DATABASE_READ_ONLY_NOT_PROVEN");
}
export async function assertReadOnlyDatabase(pool: Pick<Pool, "connect">): Promise<void> {
  const client = await pool.connect();
  try { await assertReadOnlyDatabaseClient(client); }
  finally { client.release(); }
}
