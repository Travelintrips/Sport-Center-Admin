import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { Client } = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url))("pg");
const rawUrl = process.env.BOOKING_MIRROR_STATUS_PG_URL;
assert.ok(rawUrl, "BOOKING_MIRROR_STATUS_PG_URL is required");
const url = new URL(rawUrl);
assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
assert.equal(url.hostname, "127.0.0.1", "Only loopback PostgreSQL is allowed");
assert.equal(url.port, "55446", "Dedicated regression port required");
assert.equal(url.pathname, "/x904_lan_state_rls_isolated", "Disposable database required");
assert.equal(url.search, "", "Connection-string query overrides are forbidden");
assert.equal(url.hash, "", "Connection-string fragments are forbidden");

const migration = readFileSync(new URL(
  "../artifacts/api-server/migrations/20261209122224_booking_mirror_status_runtime_update.sql",
  import.meta.url,
), "utf8");

// Existing live DEV function/trigger DDL, inspected on 2026-12-09.
// This fixture preserves SECURITY INVOKER and the complete existing status CASE.
// The migration does not replace or change either object.
const cascadeDdl = `
CREATE OR REPLACE FUNCTION sport_center.cascade_update_public_booking()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'sport_center', 'public', 'ai_platform', 'pg_temp'
AS $function$
    BEGIN
      UPDATE public.sport_bookings
      SET
        status = CASE NEW.status::text
          WHEN 'cancelled'  THEN 'cancelled'
          WHEN 'completed'  THEN 'completed'
          WHEN 'confirmed'  THEN 'confirmed'
          WHEN 'rejected'   THEN 'cancelled'
          WHEN 'expired'    THEN 'cancelled'
          WHEN 'pending_payment' THEN 'pending'
          WHEN 'waiting_confirmation' THEN 'pending'
          WHEN 'waiting_admin_approval' THEN 'pending'
          ELSE NEW.status::text
        END,
        updated_at = NOW()
      WHERE sc_booking_id = NEW.id;
      RETURN NEW;
    END;
$function$;
CREATE TRIGGER trg_cascade_update_public_booking
AFTER UPDATE OF status ON sport_center.sport_bookings
FOR EACH ROW EXECUTE FUNCTION sport_center.cascade_update_public_booking();
`;

const client = new Client({
  connectionString: rawUrl, connectionTimeoutMillis: 5000, statement_timeout: 5000,
});
const roles = ["sport_center_app", "sc_mirror_runtime_test", "sc_mirror_unrelated_test", "anon"];
const runtimeRole = "sc_mirror_runtime_test";
const checks = [];
let connected = false;
let fixtureCreated = false;

async function check(name, run) {
  await run();
  checks.push(name);
}
async function asRole(role, run) {
  assert.ok(roles.includes(role));
  await client.query("BEGIN");
  try {
    await client.query('SET LOCAL ROLE "' + role + '"');
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
async function denied(role, sql, values) {
  await assert.rejects(asRole(role, tx => tx.query(sql, values)), error => error.code === "42501");
}
async function securitySnapshot() {
  const objects = (await client.query(`
    SELECT c.oid::regclass::text AS object,c.relacl::text AS acl,
           c.relowner,c.relrowsecurity,c.relforcerowsecurity
    FROM pg_class c
    WHERE c.oid IN ('sport_center.sport_bookings'::regclass,
                    'sport_center.sport_payments'::regclass,
                    'sport_center.facility_company_mappings'::regclass,
                    'public.sport_bookings'::regclass,
                    'public.sc_mirror_finance_control'::regclass)
    ORDER BY c.oid
  `)).rows;
  const fn = (await client.query(`
    SELECT proowner,prosecdef,proacl::text,proconfig,prosrc
    FROM pg_proc WHERE oid='sport_center.cascade_update_public_booking()'::regprocedure
  `)).rows[0];
  const triggers = (await client.query(`
    SELECT pg_get_triggerdef(oid) AS definition
    FROM pg_trigger WHERE tgrelid='sport_center.sport_bookings'::regclass
      AND NOT tgisinternal ORDER BY tgname
  `)).rows;
  return { objects, fn, triggers };
}
async function policySnapshot() {
  return (await client.query(`
    SELECT polname,polcmd,polpermissive,polroles::text,
           pg_get_expr(polqual,polrelid) AS using_expr,
           pg_get_expr(polwithcheck,polrelid) AS check_expr
    FROM pg_policy WHERE polrelid='public.sport_bookings'::regclass ORDER BY polname
  `)).rows;
}
async function controlRows() {
  return (await client.query(`
    SELECT * FROM public.sport_bookings WHERE id>=3 ORDER BY id
  `)).rows;
}

try {
  await client.connect();
  connected = true;
  const environment = (await client.query(`
    SELECT current_database() AS name,
           current_setting('server_version_num')::integer AS version,
           to_regnamespace('sport_center') IS NULL AS schema_absent,
           to_regclass('public.sport_bookings') IS NULL AS mirror_absent,
           to_regclass('public.sc_mirror_finance_control') IS NULL AS control_absent
  `)).rows[0];
  assert.equal(environment.name, "x904_lan_state_rls_isolated");
  assert.ok(environment.version >= 170000 && environment.version < 180000);
  assert.equal(environment.schema_absent, true, "Refuse to replace an existing schema");
  assert.equal(environment.mirror_absent, true, "Refuse to replace an existing mirror");
  assert.equal(environment.control_absent, true);
  assert.equal((await client.query(
    "SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[])", [roles],
  )).rowCount, 0, "Fixture roles must be absent");

  await client.query("BEGIN");
  await client.query(`
    CREATE ROLE sport_center_app NOLOGIN INHERIT NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE sc_mirror_runtime_test NOLOGIN INHERIT NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE sc_mirror_unrelated_test NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT sport_center_app TO sc_mirror_runtime_test;
    CREATE SCHEMA sport_center;
    CREATE TABLE sport_center.sport_bookings (
      id integer PRIMARY KEY, order_number text NOT NULL,
      facility_id integer NOT NULL, status text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE sport_center.sport_payments (
      id integer PRIMARY KEY, booking_id integer NOT NULL, status text NOT NULL
    );
    CREATE TABLE sport_center.facility_company_mappings (
      id integer PRIMARY KEY, facility_id integer NOT NULL, company_id integer NOT NULL,
      is_active boolean NOT NULL, approval_status text NOT NULL
    );
    CREATE TABLE public.sport_bookings (
      id integer PRIMARY KEY, sc_booking_id integer, company_id integer NOT NULL,
      booking_number text NOT NULL, status text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT '2026-12-01T00:00:00Z',
      payment_status text NOT NULL DEFAULT 'unpaid', total_amount numeric NOT NULL DEFAULT 30000,
      customer_name text NOT NULL DEFAULT 'SYNTHETIC QA',
      customer_phone text NOT NULL DEFAULT 'SYNTHETIC QA'
    );
    CREATE TABLE public.sc_mirror_finance_control(id integer PRIMARY KEY);
    ALTER TABLE sport_center.sport_bookings ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sport_center.sport_payments ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sport_center.facility_company_mappings ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.sport_bookings ENABLE ROW LEVEL SECURITY;
    CREATE POLICY source_bookings_backend ON sport_center.sport_bookings
      FOR ALL TO sport_center_app USING(true) WITH CHECK(true);
    CREATE POLICY source_payments_backend ON sport_center.sport_payments
      FOR ALL TO sport_center_app USING(true) WITH CHECK(true);
    CREATE POLICY mapping_backend_read ON sport_center.facility_company_mappings
      FOR SELECT TO sport_center_app USING(true);
    GRANT USAGE ON SCHEMA sport_center TO sport_center_app;
    GRANT SELECT,INSERT,UPDATE ON sport_center.sport_bookings,
      sport_center.sport_payments TO sport_center_app;
    GRANT SELECT ON sport_center.facility_company_mappings TO sport_center_app;
    INSERT INTO sport_center.facility_company_mappings VALUES
      (1,6,1,true,'OWNER_APPROVED'), (2,7,2,true,'OWNER_APPROVED'),
      (3,8,1,false,'OWNER_APPROVED'), (4,9,1,true,'PENDING'),
      (5,10,1,true,'OWNER_APPROVED'), (6,10,2,true,'OWNER_APPROVED'),
      (7,11,1,true,'OWNER_APPROVED'), (8,11,1,true,'OWNER_APPROVED');
    INSERT INTO sport_center.sport_bookings(id,order_number,facility_id,status) VALUES
      (178,'QA-178',6,'pending_payment'), (179,'QA-179',6,'pending_payment'),
      (180,'QA-180',7,'pending_payment'), (181,'QA-181',6,'pending_payment'),
      (190,'QA-190',8,'pending_payment'), (191,'QA-191',9,'pending_payment'),
      (192,'QA-192',10,'pending_payment'), (193,'QA-193',11,'pending_payment');
    INSERT INTO sport_center.sport_payments VALUES(35,178,'pending');
    INSERT INTO public.sport_bookings(id,sc_booking_id,company_id,booking_number,status) VALUES
      (1,178,1,'QA-178','completed'), (2,179,1,'QA-179','pending'),
      (3,178,1,'WRONG-ORDER','pending'), (4,178,2,'QA-178','pending'),
      (5,9999,1,'NO-SOURCE','pending'), (6,NULL,1,'NATIVE-PUBLIC','pending'),
      (7,180,2,'QA-180','pending'), (8,190,1,'QA-190','pending'),
      (9,191,1,'QA-191','pending'), (10,192,1,'QA-192','pending'),
      (11,193,1,'QA-193','pending');
  `);
  await client.query(cascadeDdl);
  await client.query("COMMIT");
  fixtureCreated = true;
  const originalSecurity = await securitySnapshot();
  const originalControls = await controlRows();

  await check("missing mirror permission rolls back the booking update and preserves saved payment", async () => {
    await denied(runtimeRole,
      "UPDATE sport_center.sport_bookings SET status='waiting_confirmation',updated_at=now() WHERE id=178");
    assert.equal((await client.query("SELECT status FROM sport_center.sport_bookings WHERE id=178")).rows[0].status, "pending_payment");
    assert.deepEqual((await client.query("SELECT * FROM sport_center.sport_payments")).rows,
      [{ id: 35, booking_id: 178, status: "pending" }]);
    assert.equal((await client.query("SELECT status FROM public.sport_bookings WHERE id=1")).rows[0].status, "completed");
  });

  await check("RLS-disabled target refuses migration without granting columns or policies", async () => {
    await client.query("ALTER TABLE public.sport_bookings DISABLE ROW LEVEL SECURITY");
    const before = await securitySnapshot();
    const columns = (await client.query(`
      SELECT attname,attacl::text FROM pg_attribute
      WHERE attrelid='public.sport_bookings'::regclass AND attnum>0 AND NOT attisdropped
      ORDER BY attnum
    `)).rows;
    try {
      await assert.rejects(client.query(migration), error =>
        error.code === "P0001" && /BOOKING_MIRROR_RLS_REQUIRED/.test(error.message));
      await client.query("ROLLBACK");
      assert.deepEqual(await securitySnapshot(), before);
      assert.deepEqual(await policySnapshot(), []);
      assert.deepEqual((await client.query(`
        SELECT attname,attacl::text FROM pg_attribute
        WHERE attrelid='public.sport_bookings'::regclass AND attnum>0 AND NOT attisdropped
        ORDER BY attnum
      `)).rows, columns);
    } finally {
      await client.query("ROLLBACK");
      await client.query("ALTER TABLE public.sport_bookings ENABLE ROW LEVEL SECURITY");
    }
    assert.deepEqual(await securitySnapshot(), originalSecurity);
  });

  await client.query(migration);

  await check("only the three required column privileges are added", async () => {
    const columns = (await client.query(`
      SELECT attname,has_column_privilege($1,attrelid,attname,'SELECT') AS can_select,
             has_column_privilege($1,attrelid,attname,'UPDATE') AS can_update
      FROM pg_attribute WHERE attrelid='public.sport_bookings'::regclass
        AND attnum>0 AND NOT attisdropped ORDER BY attnum
    `, [runtimeRole])).rows;
    for (const column of columns) {
      assert.equal(column.can_select, column.attname === "sc_booking_id");
      assert.equal(column.can_update, ["status", "updated_at"].includes(column.attname));
    }
    const tableRights = (await client.query(`
      SELECT has_table_privilege($1,'public.sport_bookings','SELECT') AS read,
             has_table_privilege($1,'public.sport_bookings','UPDATE') AS update,
             has_table_privilege($1,'public.sport_bookings','INSERT') AS insert,
             has_table_privilege($1,'public.sport_bookings','DELETE') AS delete,
             has_table_privilege($1,'public.sport_bookings','TRUNCATE') AS truncate
    `, [runtimeRole])).rows[0];
    assert.deepEqual(tableRights, { read: false, update: false, insert: false, delete: false, truncate: false });
    assert.deepEqual(await securitySnapshot(), originalSecurity);
    assert.equal(originalSecurity.fn.prosecdef, false);
  });

  await check("read policy exposes only exact source/order/company bridges with one approved owner", async () => {
    const visible = await asRole(runtimeRole, tx => tx.query(
      "SELECT sc_booking_id FROM public.sport_bookings ORDER BY sc_booking_id"));
    assert.deepEqual(visible.rows.map(row => row.sc_booking_id), [178, 179, 180]);
  });

  await check("AFTER trigger sees NEW source status and repairs a stale mirror", async () => {
    await asRole(runtimeRole, tx => tx.query(
      "UPDATE sport_center.sport_bookings SET status='waiting_confirmation',updated_at=now() WHERE id=178"));
    const row = (await client.query("SELECT status,updated_at FROM public.sport_bookings WHERE id=1")).rows[0];
    assert.equal(row.status, "pending");
    assert.ok(row.updated_at > new Date("2026-12-01T00:00:00Z"));
    assert.deepEqual(await controlRows(), originalControls);
  });

  await check("an existing saved payment can transition with its booking without another insertion", async () => {
    await asRole(runtimeRole, async tx => {
      await tx.query("UPDATE sport_center.sport_payments SET status='confirmed' WHERE id=35");
      await tx.query("UPDATE sport_center.sport_bookings SET status='confirmed',updated_at=now() WHERE id=178");
    });
    assert.deepEqual((await client.query("SELECT * FROM sport_center.sport_payments")).rows,
      [{ id: 35, booking_id: 178, status: "confirmed" }]);
    assert.equal((await client.query("SELECT status FROM public.sport_bookings WHERE id=1")).rows[0].status, "confirmed");
  });

  await check("WITH CHECK rejects arbitrary direct status changes", async () => {
    await denied(runtimeRole,
      "UPDATE public.sport_bookings SET status='completed',updated_at=now() WHERE sc_booking_id=178");
    assert.equal((await client.query("SELECT status FROM public.sport_bookings WHERE id=1")).rows[0].status, "confirmed");
  });

  await check("all existing status CASE branches remain synchronized", async () => {
    const cases = [
      ["cancelled", "cancelled"], ["completed", "completed"], ["confirmed", "confirmed"],
      ["rejected", "cancelled"], ["expired", "cancelled"], ["pending_payment", "pending"],
      ["waiting_confirmation", "pending"], ["waiting_admin_approval", "pending"],
      ["pending", "pending"],
    ];
    for (const [source, projected] of cases) {
      await asRole(runtimeRole, tx => tx.query(
        "UPDATE sport_center.sport_bookings SET status=$1,updated_at=now() WHERE id=179", [source]));
      assert.equal((await client.query("SELECT status FROM public.sport_bookings WHERE id=2")).rows[0].status, projected);
    }
  });

  await check("a source booking without a mirror updates without creating a projection", async () => {
    await asRole(runtimeRole, tx => tx.query(
      "UPDATE sport_center.sport_bookings SET status='waiting_confirmation',updated_at=now() WHERE id=181"));
    assert.equal((await client.query("SELECT 1 FROM public.sport_bookings WHERE sc_booking_id=181")).rowCount, 0);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM public.sport_bookings")).rows[0].n, 11);
  });

  await check("inactive, unapproved and ambiguous company mappings cannot update a mirror", async () => {
    for (const id of [190, 191, 192, 193, 9999]) {
      const result = await asRole(runtimeRole, tx => tx.query(
        "UPDATE public.sport_bookings SET status='pending',updated_at=now() WHERE sc_booking_id=$1", [id]));
      assert.equal(result.rowCount, 0);
    }
    assert.deepEqual(await controlRows(), originalControls);
  });

  await check("PII, amounts, payment status and identity columns remain closed", async () => {
    for (const sql of [
      "SELECT customer_name FROM public.sport_bookings",
      "SELECT status FROM public.sport_bookings",
      "UPDATE public.sport_bookings SET total_amount=1 WHERE sc_booking_id=178",
      "UPDATE public.sport_bookings SET payment_status='paid' WHERE sc_booking_id=178",
      "UPDATE public.sport_bookings SET sc_booking_id=179 WHERE sc_booking_id=178",
      "UPDATE public.sport_bookings SET company_id=2 WHERE sc_booking_id=178",
      "UPDATE public.sport_bookings SET booking_number='FORGED' WHERE sc_booking_id=178",
      "INSERT INTO public.sport_bookings(id,company_id,booking_number,status) VALUES(99,1,'FORGED','confirmed')",
      "DELETE FROM public.sport_bookings WHERE sc_booking_id=178",
      "TRUNCATE public.sport_bookings",
      "INSERT INTO public.sc_mirror_finance_control VALUES(1)",
    ]) await denied(runtimeRole, sql);
  });

  for (const role of ["sc_mirror_unrelated_test", "anon"]) {
    await check(role + " receives no public mirror column access", async () => {
      await denied(role, "SELECT sc_booking_id FROM public.sport_bookings");
      await denied(role, "UPDATE public.sport_bookings SET status='pending' WHERE sc_booking_id=178");
    });
  }

  await check("anon remains default-denied by RLS even with temporary fixture column grants", async () => {
    await client.query("BEGIN");
    try {
      await client.query("GRANT SELECT(sc_booking_id),UPDATE(status,updated_at) ON public.sport_bookings TO anon");
      await client.query("SET LOCAL ROLE anon");
      assert.equal((await client.query("SELECT sc_booking_id FROM public.sport_bookings")).rowCount, 0);
      assert.equal((await client.query(
        "UPDATE public.sport_bookings SET status='pending',updated_at=now() WHERE sc_booking_id=178")).rowCount, 0);
    } finally {
      await client.query("ROLLBACK");
    }
  });

  await check("migration is idempotent and changes no trigger, owner, table privilege or fixture data", async () => {
    const policies = await policySnapshot();
    const rows = (await client.query("SELECT * FROM public.sport_bookings ORDER BY id")).rows;
    await client.query(migration);
    assert.deepEqual(await policySnapshot(), policies);
    assert.deepEqual(await securitySnapshot(), originalSecurity);
    assert.deepEqual((await client.query("SELECT * FROM public.sport_bookings ORDER BY id")).rows, rows);
    assert.equal((await client.query(
      "SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[]) AND (rolsuper OR rolbypassrls)", [roles])).rowCount, 0);
  });
} catch (error) {
  process.exitCode = 1;
  console.error(JSON.stringify({ pass: false, error: error.message, code: error.code ?? null, passed: checks.length }));
} finally {
  if (connected) {
    await client.query("ROLLBACK");
    if (fixtureCreated) {
      await client.query("DROP TABLE public.sport_bookings");
      await client.query("DROP TABLE public.sc_mirror_finance_control");
      await client.query("DROP SCHEMA sport_center CASCADE");
      for (const role of [...roles].reverse()) await client.query('DROP ROLE "' + role + '"');
    }
    await client.end();
  }
}
if (!process.exitCode) console.log(JSON.stringify({
  pass: true, postgresMajor: 17, database: "x904_lan_state_rls_isolated",
  passed: checks.length, checks, fixtureCleanedUp: true,
}));
