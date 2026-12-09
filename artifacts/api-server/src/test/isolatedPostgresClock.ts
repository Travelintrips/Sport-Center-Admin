import type { Pool } from "pg";

/** Database-local clock fixture. Never install in a persistent or remote DB.
 * PostgreSQL built-in function OIDs bypass an ordinary body replacement, so
 * preserve the stock now() under a temporary name and create a separate OID.
 * Only SQL now() is controlled; clock_timestamp/CURRENT_TIMESTAMP stay real.
 * Financial cases may switch this wrapper to the real transaction clock.
 * No business trigger, policy, entitlement or receipt is replaced or relaxed.
 */
export async function installIsolatedPostgresClock(pool: Pool, initial: Date) {
  const configured = new URL(process.env.GYM_PIN_PIPELINE_PG_URL || "invalid:");
  const app = new URL(process.env.SUPABASE_DATABASE_URL_DEV || "invalid:");
  if (process.env.NODE_ENV !== "test" || configured.hostname !== "127.0.0.1" ||
      !["55444", "55445"].includes(configured.port) ||
      configured.pathname !== "/pin700_pipeline_isolated" ||
      app.hostname !== configured.hostname || app.port !== configured.port ||
      app.pathname !== configured.pathname || app.username !== "sport_center_app") {
    throw new Error("ISOLATED_CLOCK_LOCAL_DATABASE_REQUIRED");
  }
  const guard = (await pool.query(`SELECT current_database() AS database,
    host(inet_server_addr()) AS host,inet_server_port() AS port,
    to_regnamespace('sport_center') IS NULL AS empty_application_schema,
    p.oid AS original_oid,md5(pg_get_functiondef('pg_catalog.now()'::regprocedure)) AS original_hash,
    l.lanname AS original_language,p.prosrc AS original_source,p.prosecdef
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid='pg_catalog.now()'::regprocedure`)).rows[0];
  const directLocal = guard.host === "127.0.0.1" && String(guard.port) === configured.port;
  // GitHub's explicit local service forwards 55444 to its private bridge:5432.
  const dockerCi = process.env.GITHUB_ACTIONS === "true" && process.env.CI === "true" &&
    process.env.GYM_PIN_PIPELINE_DOCKER_SERVICE === "true" && configured.port === "55444" &&
    Number(guard.port) === 5432 && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(guard.host);
  if (guard.database !== "pin700_pipeline_isolated" || !(directLocal || dockerCi) || !guard.empty_application_schema ||
      guard.original_language !== "internal" || guard.original_source !== "now" || guard.prosecdef) {
    throw new Error("ISOLATED_CLOCK_REQUIRES_EMPTY_DISPOSABLE_DATABASE_AND_STOCK_NOW");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA isolated_clock;
      REVOKE ALL ON SCHEMA isolated_clock FROM PUBLIC;
      CREATE TABLE isolated_clock.value(singleton boolean PRIMARY KEY CHECK(singleton),at timestamptz NOT NULL);
      ALTER FUNCTION pg_catalog.now() RENAME TO isolated_original_now;
      CREATE FUNCTION pg_catalog.now() RETURNS timestamptz
        LANGUAGE sql STABLE SECURITY DEFINER PARALLEL UNSAFE SET search_path=pg_catalog
        AS $clock$ SELECT at FROM isolated_clock.value WHERE singleton $clock$`);
    await client.query("INSERT INTO isolated_clock.value VALUES(true,$1)", [initial]);
    const verified = (await client.query("SELECT now() AS at")).rows[0].at as Date;
    if (verified.getTime() !== initial.getTime()) throw new Error("INITIAL_ISOLATED_DATABASE_CLOCK_DIVERGED");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK"); throw error;
  } finally { client.release(); }
  let moves = 1;
  let transactionClock = false;
  const set = async (at: Date) => {
    if (!Number.isFinite(at.getTime())) throw new Error("INVALID_ISOLATED_CLOCK");
    // Later financial cases deliberately model historical application events
    // against the real SQL transaction clock, including its exact RLS equality.
    if (transactionClock) return;
    await pool.query("UPDATE isolated_clock.value SET at=$1 WHERE singleton", [at]);
    const actual = (await pool.query("SELECT now() AS at")).rows[0].at as Date;
    if (actual.getTime() !== at.getTime()) throw new Error("ISOLATED_DATABASE_CLOCK_DIVERGED");
    moves++;
  };
  return {
    set,
    async useTransactionClock() {
      const before = (await pool.query(`SELECT oid,proowner,prosecdef,proconfig
        FROM pg_proc WHERE oid='pg_catalog.now()'::regprocedure`)).rows[0];
      // Preserve this wrapper's OID and every dependent default/policy. A full
      // restore uses CASCADE and is only safe after all fixture tests finish.
      await pool.query(`CREATE OR REPLACE FUNCTION pg_catalog.now() RETURNS timestamptz
        LANGUAGE sql STABLE SECURITY DEFINER PARALLEL UNSAFE SET search_path=pg_catalog
        AS $clock$ SELECT pg_catalog.isolated_original_now() $clock$`);
      const proof = (await pool.query(`SELECT oid,proowner,prosecdef,proconfig,
        now()=transaction_timestamp() AS same_transaction_clock
        FROM pg_proc WHERE oid='pg_catalog.now()'::regprocedure`)).rows[0];
      if (proof.oid !== before.oid || proof.proowner !== before.proowner ||
          proof.prosecdef !== before.prosecdef || JSON.stringify(proof.proconfig) !== JSON.stringify(before.proconfig) ||
          proof.same_transaction_clock !== true)
        throw new Error("ISOLATED_TRANSACTION_CLOCK_MODE_FAILED");
      transactionClock = true;
      return { oidPreserved: true, sameTransactionClock: true };
    },
    async restore() {
      const restoreClient = await pool.connect();
      try {
        await restoreClient.query("BEGIN");
        // Dependencies are only disposable fixture defaults/functions created
        // after installation; CASCADE cannot reach another database.
        await restoreClient.query(`DROP FUNCTION pg_catalog.now() CASCADE;
          ALTER FUNCTION pg_catalog.isolated_original_now() RENAME TO now;
          DROP SCHEMA isolated_clock CASCADE`);
        const restored = (await restoreClient.query(`SELECT
          p.oid AS restored_oid,md5(pg_get_functiondef('pg_catalog.now()'::regprocedure)) AS restored_hash,
          l.lanname,p.prosrc,p.prosecdef
          FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
          WHERE p.oid='pg_catalog.now()'::regprocedure`)).rows[0];
        if (restored.restored_oid !== guard.original_oid || restored.restored_hash !== guard.original_hash || restored.lanname !== "internal" ||
            restored.prosrc !== "now" || restored.prosecdef) throw new Error("STOCK_DATABASE_CLOCK_RESTORE_FAILED");
        await restoreClient.query("COMMIT");
        return { database:guard.database,host:guard.host,port:guard.port,moves,
          originalOid:guard.original_oid,restoredOid:restored.restored_oid,
          originalHash:guard.original_hash,restoredHash:restored.restored_hash,transactionClock,restored:true };
      } catch (error) {
        await restoreClient.query("ROLLBACK"); throw error;
      } finally { restoreClient.release(); }
    },
  };
}
