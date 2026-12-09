import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { Client } = require("pg");

// Standalone PostgreSQL test: no application imports, secrets, schedulers or hardware.
// Use a dedicated disposable PG17 cluster, not another project's shared local cluster.
const rawUrl = process.env.X904_LAN_STATE_RLS_PG_URL;
assert.ok(rawUrl, "X904_LAN_STATE_RLS_PG_URL is required");
const url = new URL(rawUrl);
assert.ok(["postgres:", "postgresql:"].includes(url.protocol), "PostgreSQL URL required");
assert.equal(url.hostname, "127.0.0.1", "Only loopback PostgreSQL is allowed");
assert.equal(url.port, "55446", "Dedicated local regression port required");
assert.equal(url.pathname, "/x904_lan_state_rls_isolated", "Disposable database required");
assert.equal(url.search, "", "Connection-string query overrides are forbidden");
assert.equal(url.hash, "", "Connection-string fragments are forbidden");

const migration = readFileSync(new URL(
  "../artifacts/api-server/migrations/20261209111612_x904_lan_state_backend_read.sql",
  import.meta.url,
), "utf8");
const client = new Client({
  connectionString: rawUrl,
  connectionTimeoutMillis: 5000,
  statement_timeout: 5000,
});
const roles = ["sport_center_app", "sc_x904_rls_runtime_test", "sc_x904_rls_unrelated_test", "anon"];
const targetSerial = "TDBD234200545";
const otherSerial = "LOCAL-OTHER-DEVICE";
const checks = [];
let connected = false;
let fixtureCreated = false;

async function check(name, run) {
  await run();
  checks.push(name);
}

async function asRole(role, run) {
  assert.ok(roles.includes(role), "Only fixture roles are allowed");
  await client.query("BEGIN");
  try {
    await client.query(`SET LOCAL ROLE "${role}"`);
    return await run();
  } finally {
    await client.query("ROLLBACK");
  }
}

async function expectPermissionDenied(role, query) {
  await asRole(role, async () => {
    await assert.rejects(client.query(query), (error) => error.code === "42501");
  });
}

// Same completed-snapshot join used by GET /api/admin/gym-x904/users.
async function inventory(serial = targetSerial) {
  return (await client.query(`
    SELECT u.user_pin AS "userPin", u.device_uid AS "deviceUid",
           u.display_name AS "displayName", u.device_role AS "deviceRole"
    FROM sport_center.gym_x904_lan_users u
    JOIN sport_center.gym_x904_lan_state s
      ON s.device_serial = u.device_serial
     AND s.last_snapshot_id = u.last_seen_snapshot
    WHERE u.device_serial = $1
    ORDER BY u.user_pin
  `, [serial])).rows;
}

async function stateRows() {
  return (await client.query("SELECT * FROM sport_center.gym_x904_lan_state ORDER BY device_serial")).rows;
}

try {
  await client.connect();
  connected = true;
  const environment = (await client.query(`
    SELECT current_database() AS name,
           current_setting('server_version_num')::integer AS version,
           to_regnamespace('sport_center') IS NULL AS schema_absent
  `)).rows[0];
  assert.equal(environment.name, "x904_lan_state_rls_isolated");
  assert.ok(environment.version >= 170000 && environment.version < 180000, "PostgreSQL 17 required");
  assert.equal(environment.schema_absent, true, "Refuse to replace an existing schema");
  assert.equal((await client.query("SELECT 1 FROM pg_roles WHERE rolname = ANY($1::text[])", [roles])).rowCount, 0,
    "Fixture role names must be absent: use a dedicated cluster");

  await client.query("BEGIN");
  await client.query(`
    CREATE ROLE sport_center_app NOLOGIN INHERIT NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE sc_x904_rls_runtime_test NOLOGIN INHERIT NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE sc_x904_rls_unrelated_test NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT sport_center_app TO sc_x904_rls_runtime_test;
    CREATE SCHEMA sport_center;
    CREATE TABLE sport_center.gym_x904_lan_state (
      device_serial text PRIMARY KEY,
      last_snapshot_id uuid NOT NULL,
      user_count integer NOT NULL CHECK (user_count >= 0),
      device_log_count integer NOT NULL CHECK (device_log_count >= 0),
      stored_log_count integer NOT NULL CHECK (stored_log_count >= 0),
      last_authenticated_at timestamptz NOT NULL,
      last_complete_at timestamptz NOT NULL
    );
    CREATE TABLE sport_center.gym_x904_lan_users (
      device_serial text NOT NULL, user_pin text NOT NULL,
      device_uid integer NOT NULL, display_name text NOT NULL, device_role integer NOT NULL,
      last_seen_snapshot uuid NOT NULL, last_seen_at timestamptz NOT NULL,
      PRIMARY KEY (device_serial,user_pin)
    );
    INSERT INTO sport_center.gym_x904_lan_state VALUES
      ('TDBD234200545','00000000-0000-4000-8000-000000000001',1,0,0,'2026-12-01T00:00:00Z','2026-12-01T00:00:00Z'),
      ('LOCAL-OTHER-DEVICE','00000000-0000-4000-8000-000000000002',1,0,0,'2026-12-01T00:00:00Z','2026-12-01T00:00:00Z');
    INSERT INTO sport_center.gym_x904_lan_users VALUES
      ('TDBD234200545','700',343,'LOCAL CURRENT USER',0,'00000000-0000-4000-8000-000000000001','2026-12-01T00:00:00Z'),
      ('TDBD234200545','701',344,'LOCAL STALE USER',0,'00000000-0000-4000-8000-000000000003','2026-11-01T00:00:00Z'),
      ('LOCAL-OTHER-DEVICE','702',345,'LOCAL OTHER USER',0,'00000000-0000-4000-8000-000000000002','2026-12-01T00:00:00Z');
    ALTER TABLE sport_center.gym_x904_lan_state ENABLE ROW LEVEL SECURITY;
    ALTER TABLE sport_center.gym_x904_lan_users ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA sport_center TO sport_center_app,sc_x904_rls_unrelated_test,anon;
    GRANT SELECT ON sport_center.gym_x904_lan_state,sport_center.gym_x904_lan_users
      TO sport_center_app,sc_x904_rls_unrelated_test;
    CREATE POLICY local_inventory_read ON sport_center.gym_x904_lan_users
      FOR SELECT TO sport_center_app,sc_x904_rls_unrelated_test USING (true);
  `);
  await client.query("COMMIT");
  fixtureCreated = true;
  const originalState = await stateRows();
  const originalAcl = (await client.query(
    "SELECT relacl::text AS acl FROM pg_class WHERE oid='sport_center.gym_x904_lan_state'::regclass",
  )).rows[0].acl;

  await check("reproduces granted SELECT with zero visible snapshot rows", async () => {
    await asRole("sport_center_app", async () => {
      const safety = (await client.query(`
        SELECT row_security_active('sport_center.gym_x904_lan_state') AS active,
               has_table_privilege(current_user,'sport_center.gym_x904_lan_state','SELECT') AS allowed
      `)).rows[0];
      assert.deepEqual(safety, { active: true, allowed: true });
      assert.equal((await client.query("SELECT count(*)::integer AS n FROM sport_center.gym_x904_lan_users")).rows[0].n, 3);
      assert.deepEqual(await stateRows(), []);
      assert.deepEqual(await inventory(), []);
    });
  });

  await client.query(migration);
  const expected = [{ userPin: "700", deviceUid: 343, displayName: "LOCAL CURRENT USER", deviceRole: 0 }];

  await check("backend sees only the permitted device and completed roster", async () => {
    await asRole("sport_center_app", async () => {
      assert.deepEqual((await stateRows()).map((row) => row.device_serial), [targetSerial]);
      assert.deepEqual(await inventory(), expected);
      assert.deepEqual(await inventory(otherSerial), []);
    });
  });
  await check("inheriting runtime role receives the same restricted visibility", async () => {
    await asRole("sc_x904_rls_runtime_test", async () => {
      assert.equal((await client.query("SELECT row_security_active('sport_center.gym_x904_lan_state') AS active")).rows[0].active, true);
      assert.deepEqual(await inventory(), expected);
      assert.deepEqual(await inventory(otherSerial), []);
    });
  });
  await check("unrelated role with SELECT still sees no state or joined roster", async () => {
    await asRole("sc_x904_rls_unrelated_test", async () => {
      assert.deepEqual(await stateRows(), []);
      assert.deepEqual(await inventory(), []);
    });
  });
  await check("anonymous role remains denied", async () => {
    await expectPermissionDenied("anon", "SELECT * FROM sport_center.gym_x904_lan_state");
  });
  for (const [name, query] of [
    ["INSERT", "INSERT INTO sport_center.gym_x904_lan_state SELECT * FROM sport_center.gym_x904_lan_state WHERE false"],
    ["UPDATE", "UPDATE sport_center.gym_x904_lan_state SET user_count=999"],
    ["DELETE", "DELETE FROM sport_center.gym_x904_lan_state"],
    ["TRUNCATE", "TRUNCATE sport_center.gym_x904_lan_state"],
  ]) {
    await check(`${name} remains denied for the inheriting runtime role`, async () => {
      await expectPermissionDenied("sc_x904_rls_runtime_test", query);
    });
  }
  await check("policy remains SELECT-only and does not alter grants, RLS or observations", async () => {
    const policies = (await client.query(`
      SELECT cmd,roles::text[] AS roles,qual,with_check FROM pg_policies
      WHERE schemaname='sport_center' AND tablename='gym_x904_lan_state'
    `)).rows;
    assert.equal(policies.length, 1);
    assert.equal(policies[0].cmd, "SELECT");
    assert.deepEqual(policies[0].roles, ["sport_center_app"]);
    assert.match(policies[0].qual, /device_serial.*'TDBD234200545'/);
    assert.equal(policies[0].with_check, null);
    const table = (await client.query(`
      SELECT relrowsecurity,relacl::text AS acl FROM pg_class
      WHERE oid='sport_center.gym_x904_lan_state'::regclass
    `)).rows[0];
    assert.equal(table.relrowsecurity, true);
    assert.equal(table.acl, originalAcl);
    assert.deepEqual(await stateRows(), originalState);
    assert.equal((await client.query(
      "SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[]) AND (rolsuper OR rolbypassrls)", [roles],
    )).rowCount, 0);
  });
  await check("migration retry preserves the same restricted result", async () => {
    await client.query(migration);
    await asRole("sc_x904_rls_runtime_test", async () => assert.deepEqual(await inventory(), expected));
    assert.deepEqual(await stateRows(), originalState);
  });
} catch (error) {
  process.exitCode = 1;
  console.error(JSON.stringify({ pass: false, error: error.message, code: error.code ?? null }));
} finally {
  if (connected) {
    await client.query("ROLLBACK");
    if (fixtureCreated) {
      await client.query("DROP SCHEMA sport_center CASCADE");
      for (const role of [...roles].reverse()) await client.query(`DROP ROLE "${role}"`);
    }
    await client.end();
  }
}
if (!process.exitCode) {
  console.log(JSON.stringify({
    pass: true, postgresMajor: 17, database: "x904_lan_state_rls_isolated",
    passed: checks.length, checks, fixtureCleanedUp: true,
  }));
}
