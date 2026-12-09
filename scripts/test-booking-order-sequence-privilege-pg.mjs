import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../artifacts/api-server/package.json", import.meta.url));
const { Client } = require("pg");

// Sequence changes survive ROLLBACK: never run this against DEV or PROD.
// This companion uses the same disposable PG17 database as the LAN-state test.
const rawUrl = process.env.BOOKING_ORDER_SEQUENCE_PG_URL;
assert.ok(rawUrl, "BOOKING_ORDER_SEQUENCE_PG_URL is required");
const url = new URL(rawUrl);
assert.ok(["postgres:", "postgresql:"].includes(url.protocol), "PostgreSQL URL required");
assert.equal(url.hostname, "127.0.0.1", "Only loopback PostgreSQL is allowed");
assert.equal(url.port, "55446", "Dedicated local regression port required");
assert.equal(url.pathname, "/x904_lan_state_rls_isolated", "Disposable database required");
assert.equal(url.search, "", "Connection-string query overrides are forbidden");
assert.equal(url.hash, "", "Connection-string fragments are forbidden");

const migration = readFileSync(new URL(
  "../artifacts/api-server/migrations/20261209115136_booking_order_sequence_runtime_update.sql",
  import.meta.url,
), "utf8");
const allocatorSource = readFileSync(new URL(
  "../artifacts/api-server/src/lib/orderNumber.ts", import.meta.url,
), "utf8");

// Execute the existing allocator's SQL templates, without importing app pools/workers.
// Fail explicitly if its template structure changes; do not silently test a substitute.
const sequenceName = allocatorSource.match(/const BOOKING_ORDER_SEQUENCE = "([^"]+)";/)?.[1];
assert.equal(sequenceName, "sport_center.booking_order_no_seq");
const lockSql = allocatorSource.match(/sql`(SELECT pg_advisory_xact_lock\(42003\))`/)?.[1];
assert.ok(lockSql, "Actual allocator lock query was not found");
const rawQueries = [...allocatorSource.matchAll(/sql\.raw\(`([\s\S]*?)`\)/g)]
  .map((match) => match[1].replaceAll("${BOOKING_ORDER_SEQUENCE}", sequenceName));
assert.equal(rawQueries.length, 2, "Expected allocator setval and nextval templates");
assert.match(rawQueries[0], /SELECT setval\(/);
assert.match(rawQueries[0], /GREATEST\(/);
assert.match(rawQueries[1], /^SELECT nextval\(/);

const connectionOptions = {
  connectionString: rawUrl,
  connectionTimeoutMillis: 5000,
  statement_timeout: 5000,
};
const client = new Client(connectionOptions);
const roles = ["sport_center_app", "sc_order_runtime_test", "sc_order_unrelated_test", "anon"];
const runtimeRole = "sc_order_runtime_test";
const checks = [];
let connected = false;
let fixtureCreated = false;

async function check(name, run) {
  await run();
  checks.push(name);
}

async function asRole(role, run, connection = client) {
  assert.ok(roles.includes(role), "Only fixture roles are allowed");
  await connection.query("BEGIN");
  try {
    await connection.query('SET LOCAL ROLE "' + role + '"');
    const result = await run(connection);
    await connection.query("COMMIT");
    return result;
  } catch (error) {
    await connection.query("ROLLBACK");
    throw error;
  }
}

async function allocate(role = runtimeRole, connection = client) {
  return asRole(role, async (transaction) => {
    await transaction.query(lockSql);
    await transaction.query(rawQueries[0]);
    const value = Number((await transaction.query(rawQueries[1])).rows[0]?.value);
    assert.ok(Number.isSafeInteger(value) && value > 0);
    return value;
  }, connection);
}

async function denied(role, query) {
  await assert.rejects(
    asRole(role, (transaction) => transaction.query(query)),
    (error) => error.code === "42501",
  );
}

async function sequenceState() {
  return (await client.query(
    "SELECT last_value::text,is_called FROM sport_center.booking_order_no_seq",
  )).rows[0];
}

async function unchangedObjects() {
  return (await client.query(`
    SELECT c.oid::regclass::text AS object,c.relacl::text AS acl,c.relowner,
           c.relrowsecurity,c.relforcerowsecurity
    FROM pg_class c
    WHERE c.oid IN ('sport_center.sport_bookings'::regclass,
                    'sport_center.other_counter_seq'::regclass)
    ORDER BY c.oid
  `)).rows;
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
  assert.equal((await client.query(
    "SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[])", [roles],
  )).rowCount, 0, "Fixture roles must be absent: use a dedicated cluster");

  await client.query("BEGIN");
  await client.query(`
    CREATE ROLE sport_center_app NOLOGIN INHERIT NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE sc_order_runtime_test NOLOGIN INHERIT NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE sc_order_unrelated_test NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT sport_center_app TO sc_order_runtime_test;
    CREATE SCHEMA sport_center;
    CREATE TABLE sport_center.sport_bookings (order_number text PRIMARY KEY);
    CREATE SEQUENCE sport_center.booking_order_no_seq START WITH 100;
    CREATE SEQUENCE sport_center.other_counter_seq START WITH 1;
    INSERT INTO sport_center.sport_bookings VALUES ('SC-0150'),('SC-NONNUMERIC');
    GRANT USAGE ON SCHEMA sport_center TO sport_center_app,sc_order_unrelated_test,anon;
    GRANT SELECT ON sport_center.sport_bookings TO sport_center_app,sc_order_unrelated_test,anon;
    GRANT USAGE,SELECT ON SEQUENCE sport_center.booking_order_no_seq,
      sport_center.other_counter_seq TO sport_center_app;
  `);
  await client.query("COMMIT");
  fixtureCreated = true;
  const originalObjects = await unchangedObjects();
  const originalSequenceState = await sequenceState();

  await check("reproduces allocator 42501 despite inherited USAGE and SELECT", async () => {
    await asRole(runtimeRole, async (transaction) => {
      assert.deepEqual((await transaction.query(`
        SELECT has_sequence_privilege(current_user,'sport_center.booking_order_no_seq','USAGE') AS usage,
               has_sequence_privilege(current_user,'sport_center.booking_order_no_seq','SELECT') AS read,
               has_sequence_privilege(current_user,'sport_center.booking_order_no_seq','UPDATE') AS update
      `)).rows[0], { usage: true, read: true, update: false });
    });
    await assert.rejects(allocate(), (error) =>
      error.code === "42501" && /booking_order_no_seq/.test(error.message));
    assert.deepEqual(await sequenceState(), originalSequenceState);
  });

  await client.query(migration);
  await check("only the backend role and its inheriting runtime gain counter UPDATE", async () => {
    for (const role of roles) {
      const allowed = (await client.query(
        "SELECT has_sequence_privilege($1,'sport_center.booking_order_no_seq','UPDATE') AS allowed",
        [role],
      )).rows[0].allowed;
      assert.equal(allowed, role === "sport_center_app" || role === runtimeRole);
    }
    const grants = (await client.query(`
      SELECT r.rolname,e.privilege_type,e.is_grantable
      FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) e
      JOIN pg_roles r ON r.oid=e.grantee
      WHERE c.oid='sport_center.booking_order_no_seq'::regclass AND r.rolname='sport_center_app'
      ORDER BY e.privilege_type
    `)).rows;
    assert.deepEqual(grants, ["SELECT", "UPDATE", "USAGE"].map((privilege_type) => ({
      rolname: "sport_center_app", privilege_type, is_grantable: false,
    })));
    assert.deepEqual(await unchangedObjects(), originalObjects);
    assert.deepEqual(await sequenceState(), originalSequenceState);
    assert.equal((await client.query(
      "SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[]) AND (rolsuper OR rolbypassrls)", [roles],
    )).rowCount, 0);
  });

  await check("backend allocator catches up with the highest numeric SC order", async () => {
    assert.equal(await allocate("sport_center_app"), 151);
  });
  await check("concurrent inherited-role allocations are unique and increase", async () => {
    const connections = Array.from({ length: 4 }, () => new Client(connectionOptions));
    try {
      await Promise.all(connections.map((connection) => connection.connect()));
      const values = await Promise.all(connections.map((connection) => allocate(runtimeRole, connection)));
      assert.equal(new Set(values).size, 4);
      assert.deepEqual(values.sort((a, b) => a - b), [152, 153, 154, 155]);
    } finally {
      await Promise.all(connections.map((connection) => connection.end()));
    }
  });
  await check("a later imported high order advances the allocator without a collision", async () => {
    await client.query("INSERT INTO sport_center.sport_bookings VALUES ('SC-0900')");
    assert.equal(await allocate(), 901);
    assert.equal(await allocate(), 902, "Sequence must not rewind to the lower table maximum");
  });
  for (const role of ["sc_order_unrelated_test", "anon"]) {
    await check(role + " cannot allocate or set the booking counter", async () => {
      await assert.rejects(allocate(role), (error) => error.code === "42501");
      await denied(role, "SELECT setval('sport_center.booking_order_no_seq',1,true)");
      await denied(role, "SELECT nextval('sport_center.booking_order_no_seq')");
    });
  }
  await check("UPDATE on another sequence remains denied for the inherited runtime", async () => {
    await denied(runtimeRole, "SELECT setval('sport_center.other_counter_seq',10,true)");
    assert.equal((await client.query(
      "SELECT has_sequence_privilege($1,'sport_center.other_counter_seq','UPDATE') AS allowed",
      [runtimeRole],
    )).rows[0].allowed, false);
    assert.deepEqual((await client.query(
      "SELECT last_value::text,is_called FROM sport_center.other_counter_seq",
    )).rows[0], { last_value: "1", is_called: false });
  });
  for (const [name, query] of [
    ["INSERT", "INSERT INTO sport_center.sport_bookings VALUES ('SC-9999')"],
    ["UPDATE", "UPDATE sport_center.sport_bookings SET order_number='SC-9999' WHERE order_number='SC-0150'"],
    ["DELETE", "DELETE FROM sport_center.sport_bookings"],
    ["TRUNCATE", "TRUNCATE sport_center.sport_bookings"],
  ]) {
    await check("table " + name + " remains denied for the inherited runtime", async () => {
      await denied(runtimeRole, query);
    });
  }
  await check("retry is idempotent and adds no table or other-counter privilege", async () => {
    const originalAcl = (await client.query(
      "SELECT relacl::text AS acl FROM pg_class WHERE oid='sport_center.booking_order_no_seq'::regclass",
    )).rows[0].acl;
    await client.query(migration);
    assert.equal((await client.query(
      "SELECT relacl::text AS acl FROM pg_class WHERE oid='sport_center.booking_order_no_seq'::regclass",
    )).rows[0].acl, originalAcl);
    assert.deepEqual(await unchangedObjects(), originalObjects);
    assert.equal(await allocate(), 903);
    assert.deepEqual((await client.query(
      "SELECT order_number FROM sport_center.sport_bookings ORDER BY order_number",
    )).rows.map((row) => row.order_number), ["SC-0150", "SC-0900", "SC-NONNUMERIC"]);
  });
} catch (error) {
  process.exitCode = 1;
  console.error(JSON.stringify({ pass: false, error: error.message, code: error.code ?? null }));
} finally {
  if (connected) {
    await client.query("ROLLBACK");
    if (fixtureCreated) {
      await client.query("DROP SCHEMA sport_center CASCADE");
      for (const role of [...roles].reverse()) await client.query('DROP ROLE "' + role + '"');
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
